import { randomUUID } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS, planFromPrice, type BillingCycle, type CardInput, type ChangePlanInput, type PaidPlan, type PixChargeDTO, type PixInput, type SubscribeInput } from '@fincontrol/shared';
import { addMonthsUtc, trialEndFrom, type SubscriptionState } from '../../domain/plans';
import { ConflictError, ForbiddenError, ServiceUnavailableError, UnauthorizedError, UnprocessableError } from '../../http/errors';
import type { Logger } from '../../infra/logger';
import { isCanceledStatus, MercadoPagoError, type MercadoPagoClient } from '../../infra/mercadopago-client';
import { verifyMercadoPagoSignature } from '../../infra/mercadopago-signature';
import type { AuthClaims } from '../../infra/token-verifier';
import { emailHash } from '../subscriptions/subscriptions.repository';
import type { AccountOps, BillingRepository } from './billing.repository';

export const REFUSED = 'Cartão recusado. Confira os dados ou use outro cartão.';
export const UNAVAILABLE = 'O pagamento está indisponível agora. Tente de novo em alguns minutos.';
const PIX_MINUTES = 30;

export type BillingServiceDeps = {
  repo: BillingRepository;
  mp: MercadoPagoClient | null;
  clock: () => Date;
  logger: Logger;
  webOrigin: string;
  /** Só no sandbox (M10): o comprador de teste no lugar do e-mail da conta. */
  testPayerEmail: string | null;
  webhookSecret: string | null;
  /**
   * `BILLING_ENFORCED`: sem ele ligado, nada cobra (assinar e Pix respondem 503), mesmo com as credenciais do Mercado
   * Pago configuradas (CodeRabbit PR #49). Trocar, cancelar, cartão e o aviso seguem, para quem já paga.
   */
  enforced: boolean;
};

export function createBillingService(deps: BillingServiceDeps) {
  function client(): MercadoPagoClient {
    if (!deps.mp) throw new ServiceUnavailableError(UNAVAILABLE);
    return deps.mp;
  }

  /** Para criar um pagamento: o Mercado Pago configurado e a cobrança ligada (`BILLING_ENFORCED`). */
  function payingClient(): MercadoPagoClient {
    if (!deps.enforced) throw new ServiceUnavailableError(UNAVAILABLE);
    return client();
  }

  /** Converte o erro do Mercado Pago na mensagem em português. Nos logs, só o status, o código e o detalhe sem e-mails (nunca o corpo nem o token). */
  function translate(err: unknown, refusedMessage: string): Error {
    if (err instanceof MercadoPagoError && err.refused) {
      deps.logger.warn({ status: err.status, code: err.code, detail: err.detail }, 'Mercado Pago recusou');
      return new UnprocessableError(refusedMessage);
    }
    deps.logger.error({ status: err instanceof MercadoPagoError ? err.status : undefined, name: err instanceof Error ? err.name : undefined }, 'falha ao falar com o Mercado Pago');
    return new ServiceUnavailableError(UNAVAILABLE);
  }

  async function callMp<T>(fn: () => Promise<T>, refusedMessage: string): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw translate(err, refusedMessage);
    }
  }

  function payerEmail(claims: AuthClaims): string {
    const email = deps.testPayerEmail ?? claims.email?.trim();
    if (!email) throw new UnprocessableError('Sua conta precisa de um e-mail para assinar.');
    return email;
  }

  /** Recorrência do cartão que ainda existe no Mercado Pago (não cancelada), com ou sem acesso aqui. */
  const cardAgreement = (sub: SubscriptionState): sub is SubscriptionState & { providerRef: string } => sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt;

  /** Assinatura do cartão em vigor (não cancelada). */
  const cardLive = (sub: SubscriptionState): boolean =>
    sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt && (sub.status === 'trial' || sub.status === 'active');

  /** A assinatura do cartão em vigor, ou 409. */
  function liveCard(sub: SubscriptionState | null): SubscriptionState & { providerRef: string } {
    if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
    if (!cardLive(sub)) throw new ConflictError('Sua conta não tem uma assinatura no cartão em vigor.');
    return sub as SubscriptionState & { providerRef: string };
  }

  /** Roda a ação da pessoa sob a trava da conta (CodeRabbit PR #49); 409 se a conta foi apagada no meio. */
  async function locked<T>(claims: AuthClaims, fn: (ops: AccountOps) => Promise<T>): Promise<T> {
    if (claims.isAnonymous) throw new ForbiddenError('A conta demo não assina planos. Crie sua conta para assinar.');
    const done = await deps.repo.withAccount(claims.userId, fn);
    if (done === null) throw new ConflictError('Sua conta foi excluída.');
    return done;
  }

  /** Cancela no Mercado Pago; se ele recusar porque já estava cancelada, também vale. Lança o erro traduzido. */
  async function cancelRemote(mp: MercadoPagoClient, preapprovalId: string, refusedMessage: string): Promise<void> {
    try {
      await mp.updatePreapproval(preapprovalId, { status: 'cancelled' });
    } catch (err) {
      if (err instanceof MercadoPagoError && err.refused) {
        const remote = await mp.getPreapproval(preapprovalId).catch(() => null);
        if (remote && isCanceledStatus(remote.status)) return;
      }
      throw translate(err, refusedMessage);
    }
  }

  /** Cancela no Mercado Pago dentro de um aviso: o erro sai cru (500), para o Mercado Pago reenviar. */
  async function cancelForWebhook(mp: MercadoPagoClient, preapprovalId: string): Promise<void> {
    try {
      await mp.updatePreapproval(preapprovalId, { status: 'cancelled' });
    } catch (err) {
      if (err instanceof MercadoPagoError && err.refused) {
        const remote = await mp.getPreapproval(preapprovalId).catch(() => null);
        if (remote && isCanceledStatus(remote.status)) return;
      }
      throw err;
    }
  }

  /** Cancela uma assinatura criada que não chegou a ser gravada; se nem isso der, deixa no log para cancelar à mão. */
  async function compensate(userId: string, preapprovalId: string): Promise<void> {
    try {
      await cancelRemote(client(), preapprovalId, UNAVAILABLE);
      deps.logger.warn({ userId, preapprovalId }, 'assinatura criada e não gravada: cancelada no Mercado Pago');
    } catch {
      deps.logger.error({ userId, preapprovalId }, 'assinatura criada e não gravada, e o cancelamento falhou: cancelar pelo painel do Mercado Pago');
    }
  }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SAFE_ID = /^[\w-]{1,64}$/;
  const PIX_REF = /^pix_([0-9a-f-]{36})_(essential|pro)$/i;

  async function onPreapproval(id: string): Promise<void> {
    const pre = await client().getPreapproval(id);
    const userId = pre.externalReference;
    if (!userId || !UUID.test(userId)) {
      deps.logger.warn({ preapprovalId: id }, 'aviso de assinatura sem conta');
      return;
    }
    if (isCanceledStatus(pre.status) || pre.status === 'paused') {
      const done = await deps.repo.markCanceledByProvider(userId, pre.id, deps.clock());
      deps.logger.info({ userId, preapprovalId: pre.id, status: pre.status, done }, 'assinatura encerrada pelo Mercado Pago');
    }
  }

  async function onAuthorizedPayment(id: string): Promise<void> {
    const mp = client();
    const charge = await mp.getAuthorizedPayment(id);
    if (charge.paymentStatus !== 'approved' || !charge.preapprovalId) {
      // M6: recusada, o Mercado Pago tenta de novo; o acesso segue até o fim do período (e a tolerância de cobrança).
      deps.logger.info({ chargeId: id, status: charge.status, paymentStatus: charge.paymentStatus }, 'cobrança da assinatura não aprovada');
      return;
    }
    // Só para achar a conta: o resto é relido sob a trava (CodeRabbit PR #49).
    const userId = (await mp.getPreapproval(charge.preapprovalId)).externalReference;
    if (!userId || !UUID.test(userId)) {
      deps.logger.error({ chargeId: id, preapprovalId: charge.preapprovalId }, 'cobrança aprovada que não bate com nenhuma conta ou preço');
      return;
    }
    const preapprovalId = charge.preapprovalId;
    const result =
      (await deps.repo.withAccount(userId, async (ops) => {
        const pre = await mp.getPreapproval(preapprovalId);
        // O plano e o ciclo saem do valor desta cobrança (os quatro preços são distintos); sem ele, da assinatura.
        const charged = chargedPlan(charge.amountCents ?? null) ?? planFromPrice(pre.amountCents, pre.frequencyMonths);
        if (!charged) return 'unknown' as const;
        const periodEnd = pre.nextPaymentDate ?? addMonthsUtc(deps.clock(), CYCLE_MONTHS[charged.cycle]);
        return ops.activateCharge(pre.id, charge.id || id, { charged, periodEnd }, deps.clock());
      })) ?? 'other';
    if (result === 'unknown') deps.logger.error({ chargeId: id, preapprovalId }, 'cobrança aprovada que não bate com nenhuma conta ou preço');
    else if (result === 'other') deps.logger.warn({ userId, preapprovalId }, 'cobrança aprovada de uma assinatura que não é a da conta');
    else if (result === 'duplicate') deps.logger.info({ type: 'subscription_authorized_payment', resourceId: id }, 'Aviso repetido ignorado');
  }

  /** Plano e ciclo pelo valor cobrado: cada um dos quatro preços é único. */
  function chargedPlan(amountCents: number | null): { plan: PaidPlan; cycle: BillingCycle } | null {
    if (amountCents === null) return null;
    for (const plan of ['essential', 'pro'] as const) {
      for (const cycle of ['monthly', 'yearly'] as const) if (PLAN_PRICES_CENTS[plan][cycle] === amountCents) return { plan, cycle };
    }
    return null;
  }

  async function onOrder(id: string): Promise<void> {
    const order = await client().getOrder(id);
    if (order.status !== 'processed') {
      deps.logger.info({ orderId: id, status: order.status }, 'Pix ainda não pago');
      return;
    }
    const match = PIX_REF.exec(order.externalReference ?? '');
    const plan = match?.[2]?.toLowerCase() as PaidPlan | undefined;
    if (!match || !plan || order.totalCents !== PLAN_PRICES_CENTS[plan].yearly) {
      deps.logger.error({ orderId: id }, 'Pix pago que não bate com nenhuma conta ou preço');
      return;
    }
    const mp = client();
    // Sob a trava da conta: um cartão assinado depois de gerar este Pix é cancelado no Mercado Pago antes de o Pix
    // tomar o lugar dele (CodeRabbit PR #49). Se o cancelamento falhar, nada muda e o aviso volta (500); o pagamento
    // não se perde, porque a order continua paga e o reenvio a aplica.
    const result =
      (await deps.repo.withAccount(match[1]!.toLowerCase(), async (ops) => {
        // Já tratada: nada a fazer, e o cartão assinado depois não é tocado (CodeRabbit PR #49).
        if (await ops.pixHandled(order.id)) return 'duplicate' as const;
        const sub = await ops.read();
        if (sub?.status === 'courtesy') {
          await ops.holdPix(order.id, deps.clock());
          return 'held' as const;
        }
        if (sub && cardAgreement(sub)) {
          await cancelForWebhook(mp, sub.providerRef);
          await ops.markCanceled(sub.providerRef, deps.clock());
          deps.logger.info({ orderId: id, preapprovalId: sub.providerRef }, 'cartão cancelado para o Pix pago tomar o lugar');
        }
        return ops.applyPix(order.id, plan, deps.clock());
      })) ?? 'gone';
    if (result === 'gone') deps.logger.error({ orderId: id }, 'Pix pago de uma conta apagada: estornar pelo painel do Mercado Pago');
    else if (result === 'held') deps.logger.error({ orderId: id }, 'Pix pago de uma conta em cortesia: não aplicado; estornar ou acertar à mão (billing_events pix-held)');
    // Outro aviso da mesma order (outro evento ou outro x-request-id) chega aqui com o Pix já aplicado.
    else if (result === 'duplicate') deps.logger.info({ type: 'order', resourceId: id }, 'Aviso repetido ignorado');
    else deps.logger.info({ orderId: id }, 'Pix anual aplicado');
  }

  const HANDLERS: Record<string, (id: string) => Promise<void>> = {
    subscription_preapproval: onPreapproval,
    subscription_authorized_payment: onAuthorizedPayment,
    order: onOrder,
  };

  return {
    /**
     * M9: aviso do Mercado Pago. Confere o x-signature, ignora o que não tratamos, processa cada evento uma vez e
     * sempre busca o recurso no Mercado Pago. Lança (500) se o Mercado Pago falhar: o evento fica para o reenvio.
     */
    async notify(input: { xSignature?: string; xRequestId?: string; dataId?: string; type?: string; eventId?: string }): Promise<'processed' | 'duplicate' | 'ignored'> {
      if (!deps.webhookSecret || !deps.mp) throw new ServiceUnavailableError(UNAVAILABLE);
      const now = deps.clock();
      if (!verifyMercadoPagoSignature({ xSignature: input.xSignature, xRequestId: input.xRequestId, dataId: input.dataId, secret: deps.webhookSecret, now })) {
        throw new UnauthorizedError();
      }
      const type = input.type;
      const handler = type ? HANDLERS[type] : undefined;
      if (!type || !handler || !input.dataId || !SAFE_ID.test(input.dataId)) return 'ignored';
      const eventId = input.eventId && SAFE_ID.test(input.eventId) ? input.eventId : `${type}:${input.dataId}:${input.xRequestId ?? ''}`;
      if (!(await deps.repo.beginEvent(eventId, type, input.dataId, now))) {
        deps.logger.info({ type, resourceId: input.dataId }, 'Aviso repetido ignorado');
        return 'duplicate';
      }
      // Sem o callMp de propósito: a falha precisa virar 500, para o Mercado Pago reenviar, e não 422/503.
      await handler(input.dataId);
      await deps.repo.finishEvent(eventId, now);
      return 'processed';
    },

    /**
     * M3 e M5: cria a assinatura do cartão. `incomplete` com o teste livre vira `trial` de 7 dias, com a primeira
     * cobrança no fim dele; quem já testou ou está `expired` é cobrado na hora, e o estado muda com o aviso da cobrança.
     */
    async subscribe(claims: AuthClaims, input: SubscribeInput): Promise<void> {
      const mp = payingClient();
      if (claims.isAnonymous) throw new ForbiddenError('A conta demo não assina planos. Crie sua conta para assinar.');
      const email = payerEmail(claims);
      const hash = claims.email ? emailHash(claims.email) : null;
      // A assinatura criada no Mercado Pago, até a gravação aqui dar certo (compensação, CodeRabbit PR #49).
      let created: string | null = null;
      // A anterior, cancelada lá antes de criar a nova: o cancelamento vale mesmo se a nova falhar (CodeRabbit PR #49).
      let canceledOld: string | null = null;
      // Tudo sob a trava da conta (Review Focus 4). Um erro aqui dentro desfaz a reserva do teste.
      const done = await locked(claims, async (ops) => {
        const sub = await ops.read();
        if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
        if (sub.status !== 'incomplete' && sub.status !== 'expired') {
          throw new ConflictError('Sua conta já tem um plano. Para mudar, use "Trocar plano" no Perfil.');
        }
        const now = deps.clock();
        // Uma recorrência anterior ainda viva (ex.: expirada aguardando a primeira cobrança) é cancelada antes, para a
        // conta nunca ficar com duas no Mercado Pago e só uma aqui (CodeRabbit PR #49). Sem conseguir, nada é criado.
        if (cardAgreement(sub)) {
          await cancelRemote(mp, sub.providerRef, UNAVAILABLE);
          canceledOld = sub.providerRef;
          await ops.markCanceled(sub.providerRef, now);
          deps.logger.info({ userId: claims.userId, preapprovalId: sub.providerRef }, 'recorrência anterior cancelada antes de assinar de novo');
        }
        const trial = sub.status === 'incomplete' && (hash === null || (await ops.claimTrial(hash, now)));
        const startDate = trial ? trialEndFrom(now) : null;
        const pre = await callMp(
          () =>
            mp.createPreapproval({
              userId: claims.userId, plan: input.plan, cycle: input.cycle, cardTokenId: input.cardToken, payerEmail: email, startDate, backUrl: `${deps.webOrigin}/perfil`,
            }),
          REFUSED,
        );
        created = pre.id;
        await ops.saveCard({ trialEndsAt: startDate, plan: input.plan, cycle: input.cycle, providerRef: pre.id, cardLast4: input.cardLast4 ?? null });
        return { preapprovalId: pre.id, trial };
      }).catch(async (err: unknown) => {
        // Criada lá e não gravada aqui (ou o commit falhou): cancela lá, para não sobrar uma recorrência sem conta.
        if (created) await compensate(claims.userId, created);
        // A transação desfez o `markCanceled` (e a reserva do teste, que deve mesmo voltar); o cancelamento lá não volta.
        if (canceledOld) {
          await deps.repo.recordCanceled(claims.userId, canceledOld, deps.clock()).catch((e: unknown) =>
            deps.logger.error({ err: e, userId: claims.userId, preapprovalId: canceledOld }, 'falha ao gravar o cancelamento da assinatura anterior'),
          );
        }
        throw err;
      });
      deps.logger.info({ userId: claims.userId, ...done }, 'assinatura no cartão criada');
    },

    /** M4: QR code do Pix anual. O estado só muda com o aviso de pagamento aprovado. */
    async pix(claims: AuthClaims, input: PixInput): Promise<PixChargeDTO> {
      const mp = payingClient();
      const email = payerEmail(claims);
      // Sob a trava da conta: um Pix não nasce no meio de uma assinatura no cartão sendo criada (CodeRabbit PR #49).
      const order = await locked(claims, async (ops) => {
        const sub = await ops.read();
        if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
        if (cardLive(sub)) throw new ConflictError('Sua assinatura é no cartão. Para pagar no Pix, cancele a assinatura no Perfil primeiro.');
        if (sub.status === 'courtesy') throw new ConflictError('Sua conta já tem o Pro de cortesia.');
        return callMp(
        () =>
          mp.createPixOrder({
            userId: claims.userId, plan: input.plan, payerEmail: email, idempotencyKey: randomUUID(),
            // Só no sandbox: o nome APRO faz o Mercado Pago aprovar o Pix de teste sozinho.
            ...(deps.testPayerEmail ? { payerFirstName: 'APRO' } : {}),
          }),
        'Não foi possível gerar o Pix agora. Tente de novo em alguns minutos.',
        );
      });
      const now = deps.clock();
      if (!order.qrCode || !order.qrCodeBase64) {
        deps.logger.error({ orderId: order.id }, 'order do Pix sem QR code');
        throw new ServiceUnavailableError(UNAVAILABLE);
      }
      deps.logger.info({ userId: claims.userId, orderId: order.id }, 'Pix anual gerado');
      return { orderId: order.id, qrCode: order.qrCode, qrCodeBase64: order.qrCodeBase64, expiresAt: new Date(now.getTime() + PIX_MINUTES * 60_000).toISOString() };
    },

    /**
     * M7: upgrade Essencial → Pro vale na hora; downgrade e troca de ciclo entram na renovação. O valor (e a
     * frequência) da assinatura no Mercado Pago muda já, e por isso vale a partir da próxima cobrança. No teste, tudo
     * vale na hora.
     */
    async change(claims: AuthClaims, input: ChangePlanInput): Promise<void> {
      const mp = client();
      // Leitura → Mercado Pago → gravação sob a trava da conta: duas trocas seguidas não se cruzam (CodeRabbit PR #49).
      await locked(claims, async (ops) => {
        const sub = liveCard(await ops.read());
        const nowPlan: PaidPlan = sub.plan ?? 'essential';
        const nowCycle: BillingCycle = sub.billingCycle ?? 'monthly';
        const target = { plan: sub.pendingPlan ?? nowPlan, cycle: sub.pendingCycle ?? nowCycle };
        if (target.plan === input.plan && target.cycle === input.cycle) return;
        await callMp(
          () => mp.updatePreapproval(sub.providerRef, { amountCents: PLAN_PRICES_CENTS[input.plan][input.cycle], frequencyMonths: CYCLE_MONTHS[input.cycle] }),
          'Não foi possível mudar o plano agora. Tente de novo em alguns minutos.',
        );
        let data: { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null };
        if (sub.status === 'trial') {
          data = { plan: input.plan, cycle: input.cycle, pendingPlan: null, pendingCycle: null };
        } else {
          const plan: PaidPlan = input.plan === 'pro' ? 'pro' : nowPlan;
          data = { plan, cycle: nowCycle, pendingPlan: input.plan === plan ? null : input.plan, pendingCycle: input.cycle === nowCycle ? null : input.cycle };
        }
        if (!(await ops.applyChange(sub.providerRef, data))) throw new ConflictError('Sua assinatura mudou. Recarregue a página.');
      });
    },

    /** M8: cancela no Mercado Pago; o acesso segue até o fim do período. */
    async cancel(claims: AuthClaims): Promise<void> {
      const mp = client();
      const ref = await locked(claims, async (ops) => {
        const sub = await ops.read();
        // Pela recorrência, não pelo acesso: quem expirou com o cartão ainda ativo também cancela (CodeRabbit PR #49).
        if (!sub || !cardAgreement(sub)) throw new ConflictError('Sua conta não tem uma assinatura no cartão em vigor.');
        await cancelRemote(mp, sub.providerRef, 'Não foi possível cancelar agora. Tente de novo em alguns minutos.');
        await ops.markCanceled(sub.providerRef, deps.clock());
        return sub.providerRef;
      });
      deps.logger.info({ userId: claims.userId, preapprovalId: ref }, 'assinatura cancelada pela pessoa');
    },

    /**
     * Antes de apagar a conta (pela pessoa ou pela rotina): uma assinatura do cartão que não foi cancelada é cancelada
     * no Mercado Pago, para nenhuma conta apagada continuar sendo cobrada. Sem conseguir, lança 503 e nada é apagado.
     */
    async cancelBeforeDelete(userId: string): Promise<void> {
      const sub = await deps.repo.find(userId);
      if (!sub || sub.paymentMethod !== 'card' || !sub.providerRef || sub.canceledAt) return;
      try {
        await cancelRemote(client(), sub.providerRef, UNAVAILABLE);
      } catch {
        deps.logger.error({ userId, preapprovalId: sub.providerRef }, 'não foi possível cancelar a assinatura antes de apagar a conta');
        throw new ServiceUnavailableError('Não foi possível cancelar sua assinatura agora, então nada foi apagado. Tente de novo em alguns minutos.');
      }
      await deps.repo.recordCanceled(userId, sub.providerRef, deps.clock());
      deps.logger.info({ userId, preapprovalId: sub.providerRef }, 'assinatura cancelada antes de apagar a conta');
    },

    /** M8: troca o cartão da assinatura (token novo de uso único). */
    async card(claims: AuthClaims, input: CardInput): Promise<void> {
      const mp = client();
      await locked(claims, async (ops) => {
        const sub = liveCard(await ops.read());
        await callMp(() => mp.updatePreapproval(sub.providerRef, { cardTokenId: input.cardToken }), REFUSED);
        await ops.setCard(sub.providerRef, input.cardLast4 ?? null);
      });
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
