import { randomUUID } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS, planFromPrice, type BillingCycle, type CardInput, type ChangePlanInput, type PaidPlan, type CardUpgradeDTO, type PixChargeDTO, type PixPaidDTO, type UpgradePixDTO, type PixInput, type SubscribeInput, type UpgradeInput, UPGRADE_ATTEMPT_CHANGED, UPGRADE_HELD, UPGRADE_IN_PROGRESS } from '@fincontrol/shared';
import { addMonthsUtc, trialEndFrom, yearlyUpgradeOffer, type SubscriptionState } from '../../domain/plans';
import { ConflictError, ForbiddenError, ServiceUnavailableError, UnauthorizedError, UnprocessableError } from '../../http/errors';
import type { Logger } from '../../infra/logger';
import { isCanceledStatus, isLiveStatus, maskForLog, MercadoPagoError, type CreatePreapprovalInput, type MercadoPagoClient, type MpOrder, type MpPreapproval } from '../../infra/mercadopago-client';
import { verifyMercadoPagoSignature } from '../../infra/mercadopago-signature';
import type { AuthClaims } from '../../infra/token-verifier';
import { emailHash } from '../subscriptions/subscriptions.repository';
import type { AccountOps, BillingRepository, OpenPix, SweepGroup } from './billing.repository';

export const REFUSED = 'Cartão recusado. Confira os dados ou use outro cartão.';
/** 4xx do Mercado Pago que não é recusa do cartão (configuração ou validação nossa): a causa fica só no log. */
export const SUBSCRIBE_FAILED = 'Não conseguimos iniciar a assinatura agora, tente de novo em instantes.';
export const CARD_FAILED = 'Não conseguimos trocar o cartão agora, tente de novo em instantes.';
export const UPGRADE_FAILED = 'Não conseguimos fazer o pagamento agora, tente de novo em instantes.';
/** Sub-projeto 26: cartão ou Pix pago que não virou Pro; o acerto é manual (o resumo mostra o mesmo texto). */
export const UPGRADE_HELD_MESSAGE = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
/** Pix anual pago que nenhum aviso vai aplicar (cortesia, conta apagada, valor que não bate); o acerto é manual. */
export const PIX_HELD_MESSAGE = 'Recebemos o pagamento, mas não foi possível liberar o plano agora. Vamos acertar e avisar você.';
export const PIX_BUSY = 'Já existe um Pix em andamento na sua conta. Tente de novo em alguns minutos.';
export const UNAVAILABLE = 'O pagamento está indisponível agora. Tente de novo em alguns minutos.';
const PIX_MINUTES = 30;
/** Assinar faz várias chamadas ao Mercado Pago sob a trava: buscas (8 s cada, no máximo), cancelamentos e a criação (10 s cada). */
const SUBSCRIBE_TIMEOUT_MS = 90_000;
/** O que a criação ainda pode levar sob a trava: ela (10 s) e a procura da resposta perdida (3 buscas de 8 s, 5 s de esperas e a conferência pelo id). */
const CREATE_RESERVE_MS = 50_000;
/** Por quanto tempo a rotina relê as cobranças do que cancelamos: umas quatro rodadas, se alguma falhar. */
const CANCELED_WINDOW_MS = 48 * 3_600_000;
/** O limite dessa releitura: a função da rotina tem 300 s para tudo. A rodada seguinte continua de onde esta parou. */
const REREAD_LIMIT_MS = 60_000;
/** O limite para cancelar as vivas sem conta, que vem antes das exclusões e das contas vencidas na mesma função. */
const SWEEP_LIMIT_MS = 90_000;
/** A parte desse tempo das que têm referência de conta, quando há outras: estas só geram um aviso, mas também têm a sua vez. */
const SWEEP_KNOWN_SHARE = 0.75;
/** Achar e cancelar tudo antes de apagar a conta: bem abaixo da posse da exclusão (10 min) e do limite da função. */
const DELETE_LIMIT_MS = 120_000;
/** O que sobra do limite da trava para gravar a assinatura recuperada: a procura da resposta perdida para antes disso. */
const SAVE_RESERVE_MS = 2_000;
/** Uma assinatura cobrada na hora nasce depois do pedido: a folga é só para a diferença entre os relógios. */
const CLOCK_SLACK_MS = 2_000;
/** A busca do Mercado Pago se atualiza com atraso (uns 2 s no sandbox, em 2026-12-23): as esperas antes de cada procura. */
const RECOVER_DELAYS_MS: readonly number[] = [0, 2_000, 3_000];

/** Pausas entre as consultas de uma order do Pix que nasceu sem o QR (uns 6 s), e o teto se o Mercado Pago demorar. */
const PIX_WAITS_MS = [500, 1_000, 1_500, 1_500, 1_500];
const PIX_WAIT_LIMIT_MS = 8_000;

export type BillingServiceDeps = {
  /** Só para os testes não esperarem. */
  pixWaitsMs?: number[];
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
  /** Esperas antes de cada procura da assinatura cuja resposta se perdeu; os testes usam esperas curtas. */
  recoverDelaysMs?: readonly number[];
  /** O e-mail de hoje da conta, para achar as assinaturas dela antes de excluir; nulo = sem login. Lança se não der para ler. */
  accountEmail?: (userId: string) => Promise<string | null>;
  /** O limite da releitura das cobranças na rotina diária; só os testes mudam. */
  rereadLimitMs?: number;
  /** O limite para cancelar as vivas sem conta na rotina; só os testes mudam. */
  sweepLimitMs?: number;
  /** O limite da trava ao assinar; só os testes mudam. */
  subscribeTimeoutMs?: number;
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
    const reason = err instanceof MercadoPagoError ? { status: err.status, code: err.code, detail: err.detail } : {};
    deps.logger.error({ ...reason, name: err instanceof Error ? err.name : undefined }, 'falha ao falar com o Mercado Pago');
    return new ServiceUnavailableError(UNAVAILABLE);
  }

  /** Para o que envia um cartão: "Cartão recusado" só na recusa dele; outro 4xx é erro nosso, com `failedMessage`. */
  function translateCard(err: unknown, failedMessage: string): Error {
    if (err instanceof MercadoPagoError && err.refused && !err.cardRejected) {
      deps.logger.error({ status: err.status, code: err.code, detail: err.detail }, 'Mercado Pago recusou o pedido por configuração ou validação nossa, não pelo cartão');
      return new ServiceUnavailableError(failedMessage);
    }
    return translate(err, REFUSED);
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
    // Em minúsculas: a busca de assinaturas por e-mail do Mercado Pago diferencia maiúsculas.
    return email.toLowerCase();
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
  async function locked<T>(claims: AuthClaims, fn: (ops: AccountOps) => Promise<T>, opts?: { timeoutMs: number }): Promise<T> {
    if (claims.isAnonymous) throw new ForbiddenError('A conta demo não assina planos. Crie sua conta para assinar.');
    const done = await deps.repo.withAccount(claims.userId, fn, opts);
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

  /**
   * As assinaturas desta conta que estão vivas no Mercado Pago: a busca filtra pelo e-mail do pagador, e a conta é
   * comparada aqui (o filtro por referência de lá não funciona). Uma sobra criada com outro e-mail, antes de a pessoa
   * trocar o dela, fica para o aviso e para a rotina diária, que olha todas.
   */
  const liveOf = async (mp: MercadoPagoClient, { userId, payerEmail }: CreatePreapprovalInput): Promise<MpPreapproval[]> =>
    (await mp.listLivePreapprovals(payerEmail)).filter((p) => p.externalReference?.toLowerCase() === userId.toLowerCase());

  /**
   * A assinatura que esta tentativa criou sem a resposta chegar. A busca pode ainda não a mostrar, ou mostrar como viva
   * uma já cancelada: procura algumas vezes e confere o estado pelo id antes de aceitar. O início separa esta tentativa
   * de outra com o mesmo preço: é o que pedimos (o Mercado Pago corta os milissegundos) ou, na cobrada na hora, o
   * momento da criação, nunca antes de `askedAt`. O cartão não dá para comparar: a resposta só traz um id de lá.
   *
   * Tudo cabe no que resta da trava (`deadline`): depois de ela cair, a pessoa pode assinar de novo, e a procura acharia
   * a assinatura nova. Só aceita uma que não esteja ligada a nenhuma conta; sem conseguir conferir, não aceita.
   */
  async function recover(ops: AccountOps, mp: MercadoPagoClient, input: CreatePreapprovalInput, askedAt: Date, deadline: number): Promise<MpPreapproval | null> {
    const left = () => deadline - SAVE_RESERVE_MS - Date.now();
    /** A leitura, ou `fallback` se ela falhar ou se o tempo acabar antes (ela só lê: pode terminar sozinha depois). */
    const inTime = async <T>(read: () => Promise<T>, fallback: T): Promise<T> => {
      const ms = left();
      if (ms <= 0) return fallback;
      let timer: NodeJS.Timeout | undefined;
      const expired = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      });
      return Promise.race([read().catch(() => fallback), expired]).finally(() => clearTimeout(timer));
    };
    const startFits = (start: Date | null) => {
      if (!start) return false;
      if (input.startDate) return Math.abs(start.getTime() - input.startDate.getTime()) < 1_000;
      return start.getTime() >= askedAt.getTime() - CLOCK_SLACK_MS;
    };
    const fits = (p: MpPreapproval) =>
      p.status === 'authorized' && p.amountCents === PLAN_PRICES_CENTS[input.plan][input.cycle] && p.frequencyMonths === CYCLE_MONTHS[input.cycle];
    for (const ms of deps.recoverDelaysMs ?? RECOVER_DELAYS_MS) {
      if (left() <= ms) break;
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      for (const found of (await inTime(() => liveOf(mp, input), [])).filter(fits)) {
        const now = await inTime(() => mp.getPreapproval(found.id), null);
        // O início só é conferido aqui: a busca não o traz na cobrada na hora.
        if (!now || !fits(now) || !startFits(now.startDate)) continue;
        if ((await inTime(() => ops.linkOf(now.id), 'other')) === 'none' && left() > 0) return now;
      }
    }
    return null;
  }

  /**
   * Cria a assinatura sem deixar sobras. Antes, cancela a que sobrou de uma tentativa cuja resposta se perdeu; sem
   * conseguir conferir ou cancelar, nada é criado. A que ainda está ligada à conta não é sobra, nem pausada: não é
   * tocada aqui, e o estado dela lá vai em `linked`, para quem chama decidir depois de gravar a nova. As sobras achadas
   * entram em `strays`, para as cobranças delas serem registradas fora da trava. Depois de um resultado desconhecido
   * (tempo esgotado, rede, 5xx, corpo ilegível), procura a que acabou de nascer. Sob a trava da conta, com `deadline` no relógio da máquina: sem
   * tempo para terminar antes de a trava cair, nada é criado, porque a assinatura nova não seria gravada.
   */
  async function createOnce(
    ops: AccountOps,
    mp: MercadoPagoClient,
    input: CreatePreapprovalInput,
    deadline: number,
    strays: string[],
    linked: { status?: string },
  ): Promise<MpPreapproval> {
    for (const old of await callMp(() => liveOf(mp, input), UNAVAILABLE)) {
      const link = await ops.linkOf(old.id);
      if (link === 'mine') {
        linked.status = old.status;
        continue;
      }
      // A referência diz que é desta conta, mas o banco a liga a outra: vale o banco, como na rotina diária.
      if (link === 'other') {
        deps.logger.warn({ userId: input.userId, preapprovalId: old.id }, 'assinatura com a referência desta conta, mas ligada a outra: não cancelada');
        continue;
      }
      // Antes de cancelar: se só a resposta do cancelamento se perder, as cobranças dela também são registradas.
      strays.push(old.id);
      await deps.repo.noteCanceled(input.userId, old.id, deps.clock());
      await cancelRemote(mp, old.id, UNAVAILABLE);
      deps.logger.warn({ userId: input.userId, preapprovalId: old.id }, 'assinatura que sobrou de uma tentativa anterior cancelada antes de criar outra');
    }
    if (deadline - Date.now() < CREATE_RESERVE_MS) {
      deps.logger.error({ userId: input.userId }, 'assinar demorou demais antes de criar a assinatura: nada foi criado no Mercado Pago');
      throw new ServiceUnavailableError(UNAVAILABLE);
    }
    const askedAt = deps.clock();
    try {
      return await mp.createPreapproval(input);
    } catch (err) {
      if (!(err instanceof MercadoPagoError && err.refused)) {
        const mine = await recover(ops, mp, input, askedAt, deadline);
        if (mine) {
          deps.logger.warn({ userId: input.userId, preapprovalId: mine.id }, 'a resposta do Mercado Pago se perdeu, mas a assinatura foi criada: recuperada pela busca');
          return mine;
        }
      }
      throw translateCard(err, SUBSCRIBE_FAILED);
    }
  }

  /**
   * Assinatura viva que não é a de nenhuma conta: cancela, para a pessoa não ser cobrada em dobro. Sob a trava, então
   * uma criação em andamento termina antes. Só mexe quando a referência é de uma conta nossa, viva ou excluída; de
   * conta desconhecida (outro ambiente ou outra integração), só avisa. O erro sai cru.
   */
  async function cancelStray(mp: MercadoPagoClient, preapprovalId: string, userId: string): Promise<'linked' | 'canceled' | 'unknown'> {
    const settle = async (linked: boolean): Promise<'linked' | 'canceled'> => {
      if (linked) return 'linked';
      await deps.repo.noteCanceled(userId, preapprovalId, deps.clock());
      await cancelForWebhook(mp, preapprovalId);
      return 'canceled';
    };
    // Nulo = conta excluída: não há mais trava a esperar.
    const result = (await deps.repo.withAccount(userId, async (ops) => ((await ops.read()) ? settle((await ops.linkOf(preapprovalId)) !== 'none') : ('unknown' as const)))) ??
      (await settle(await deps.repo.isLinked(preapprovalId)));
    if (result === 'canceled') deps.logger.warn({ userId, preapprovalId }, 'assinatura sem conta cancelada no Mercado Pago');
    if (result === 'unknown') deps.logger.warn({ preapprovalId }, 'assinatura viva de uma conta desconhecida: conferir no painel do Mercado Pago');
    return result;
  }

  /** Cobrança aprovada de uma assinatura que não é a da conta: registra para o estorno, a não ser que já tenha dado acesso. */
  async function holdStrayCharge(chargeId: string, userId: string, preapprovalId: string): Promise<void> {
    const result = await deps.repo.holdCharge(chargeId, userId, preapprovalId, deps.clock());
    if (result !== 'held') {
      deps.logger.info({ chargeId, userId, preapprovalId, result }, 'cobrança já tratada');
      return;
    }
    deps.logger.error({ chargeId, userId, preapprovalId }, 'cobrança aprovada de uma assinatura que não é a da conta: estornar pelo painel do Mercado Pago (billing_events charge-held)');
  }

  /**
   * Cancela uma assinatura criada que não chegou a ser gravada. Confere antes, sob a trava, se ela está ligada a uma
   * conta (a gravação pode ter dado certo e só a confirmação do banco se perdeu): ligada, não é tocada. Se não der para
   * conferir ou cancelar, fica no log, e o aviso ou a rotina diária cancela.
   */
  async function compensate(mp: MercadoPagoClient, userId: string, preapprovalId: string): Promise<void> {
    try {
      const result = await cancelStray(mp, preapprovalId, userId);
      if (result === 'linked') deps.logger.warn({ userId, preapprovalId }, 'assinar falhou, mas a assinatura já está ligada a uma conta: não cancelada');
      if (result !== 'unknown') return;
    } catch {
      // Cai no log abaixo.
    }
    deps.logger.error({ userId, preapprovalId }, 'assinatura criada e não gravada, e o cancelamento falhou: conferir pelo painel do Mercado Pago');
  }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SAFE_ID = /^[\w-]{1,64}$/;
  const PIX_REF = /^pix_([0-9a-f-]{36})_(essential|pro)$/i;
  /** Sub-projeto 26: a diferença do upgrade, no Pix (order) ou no cartão avulso (payment). */
  /** `upg_<conta>` (Pix) ou `upg_<conta>_<chave da tentativa>` (cartão; CodeRabbit PR #50). */
  const UPGRADE_REF = /^upg_([0-9a-f-]{36})(?:_([0-9a-f-]{36}))?$/i;
  const UPGRADE_UNAVAILABLE = 'O upgrade com desconto não está disponível para a sua assinatura agora.';
  const UPGRADE_BUSY = 'Já existe um pagamento da diferença em andamento.';
  /** Pagamento avulso no cartão que ainda pode virar aprovado (ou aprovado esperando o aviso aplicar). */
  /** Order do Pix encerrada sem pagamento: só nesses casos nasce uma cobrança nova. */
  const PIX_FINAL_UNPAID = new Set(['expired', 'cancelled', 'canceled', 'refunded', 'rejected', 'failed']);
  const CARD_OPEN = new Set(['pending', 'in_process', 'authorized', 'approved']);

  /** Como terminou a order do Pix: com QR, já paga, encerrada sem pagamento, ou aberta sem QR (não deu para cancelar). */
  type PixOutcome = { kind: 'qr'; qrCode: string; qrCodeBase64: string } | { kind: 'paid'; order: MpOrder } | { kind: 'closed' } | { kind: 'open' };

  /** O que a order já decide sozinha; nulo se ainda falta o QR. */
  function readPix(order: MpOrder): PixOutcome | null {
    if (order.status === 'processed') return { kind: 'paid', order };
    if (PIX_FINAL_UNPAID.has(order.status)) return { kind: 'closed' };
    if (order.qrCode && order.qrCodeBase64) return { kind: 'qr', qrCode: order.qrCode, qrCodeBase64: order.qrCodeBase64 };
    return null;
  }

  /** Cancela a order; recusado (409) ou sem resposta, relê: ela pode ter sido paga ou encerrada, ou ganhado o QR. */
  async function closePix(mp: MercadoPagoClient, orderId: string, refresh: () => Promise<PixOutcome | null>): Promise<PixOutcome | null> {
    try {
      return readPix(await mp.cancelOrder(orderId));
    } catch {
      return refresh();
    }
  }

  /**
   * A order do Pix pode nascer em `processing`, sem o QR, e o Mercado Pago manda consultar de novo. Espera alguns
   * segundos; se nem o QR nem o pagamento aparecem, cancela, para não sobrar uma cobrança aberta que ninguém viu. Fora
   * da trava da conta: a espera não segura o aviso, que pode aplicar o pagamento no meio.
   */
  async function resolvePix(mp: MercadoPagoClient, created: MpOrder): Promise<PixOutcome> {
    let order = created;
    let outcome = readPix(order);
    if (outcome) return outcome;
    const seen = () => ({
      orderId: created.id, status: maskForLog(order.status), statusDetail: maskForLog(order.statusDetail), hasQrCode: !!order.qrCode, hasQrCodeBase64: !!order.qrCodeBase64,
    });
    deps.logger.warn(seen(), 'order do Pix sem QR code: consultando de novo');
    const refresh = async (): Promise<PixOutcome | null> => {
      try {
        order = await mp.getOrder(created.id);
      } catch (err) {
        deps.logger.warn({ orderId: created.id, status: err instanceof MercadoPagoError ? err.status : undefined }, 'falha ao consultar a order do Pix');
        return null;
      }
      return readPix(order);
    };
    const startedAt = performance.now();
    for (const ms of deps.pixWaitsMs ?? PIX_WAITS_MS) {
      if (performance.now() - startedAt >= PIX_WAIT_LIMIT_MS) break;
      await new Promise((done) => setTimeout(done, ms));
      outcome = await refresh();
      if (outcome) break;
    }
    if (!outcome) {
      const last = seen();
      outcome = await closePix(mp, created.id, refresh);
      if (outcome?.kind === 'closed') deps.logger.error({ ...last, canceled: true }, 'order do Pix sem QR code: encerrada sem pagamento');
      else if (!outcome) deps.logger.error({ ...seen(), canceled: false }, 'order do Pix sem QR code, e o cancelamento falhou: conferir pelo painel do Mercado Pago');
    } else if (outcome.kind === 'closed') deps.logger.error({ ...seen(), canceled: false }, 'order do Pix encerrada pelo Mercado Pago sem QR code');
    if (outcome?.kind === 'paid') deps.logger.info(seen(), 'order do Pix já paga antes de mostrar o QR code');
    return outcome ?? { kind: 'open' };
  }

  /** O que fazer com a tentativa anterior de pagar a diferença antes de cobrar de novo (QA item B, CodeRabbit PR #50). */
  type Previous =
    | { kind: 'none' }
    | { kind: 'reuse-pix'; charge: UpgradePixDTO }
    | { kind: 'reuse-key'; key: string }
    | { kind: 'applied'; attemptId: string }
    | { kind: 'held' };
  const heldError = () => new ConflictError(UPGRADE_HELD_MESSAGE, { code: UPGRADE_HELD });
  const busyError = () => new ConflictError(UPGRADE_BUSY, { code: UPGRADE_IN_PROGRESS });

  /**
   * Sob a trava, antes de qualquer cobrança nova: retida (held) bloqueia até o acerto manual; pendente é consultada no
   * Mercado Pago, e a que já foi paga sem o aviso chegar é aplicada agora, como o aviso faria; Pix válido volta igual;
   * cartão em análise dá 409; tentativa de cartão gravada sem o pagamento (a resposta se perdeu) reaproveita a mesma
   * chave de idempotência, para o Mercado Pago não cobrar duas vezes. Recusada, vencida ou aplicada: segue.
   */
  async function previousAttempt(ops: AccountOps, mp: MercadoPagoClient, method: 'pix' | 'card'): Promise<Previous> {
    const open = await ops.openUpgrade();
    if (!open || open.status === 'applied' || open.status === 'rejected' || open.status === 'failed') return { kind: 'none' };
    if (open.status === 'held') throw heldError();
    const now = deps.clock().getTime();
    const fresh = open.createdAt.getTime() + PIX_MINUTES * 60_000 > now;
    if (open.method === 'card' && open.paymentId === null) {
      if (method === 'card') return { kind: 'reuse-key', key: open.attemptId };
      if (fresh) throw busyError();
      return { kind: 'none' };
    }
    if (open.method === 'card') {
      const paymentId = open.paymentId!;
      const payment = await callMp(() => mp.getPayment(paymentId), UNAVAILABLE);
      if (payment.status === 'approved') return reconcile(ops, mp, payment.id, payment.amountCents, open.attemptId);
      if (CARD_OPEN.has(payment.status)) throw busyError();
      return { kind: 'none' };
    }
    const order = await callMp(() => mp.getOrder(open.attemptId), UNAVAILABLE);
    if (order.status === 'processed') return reconcile(ops, mp, order.id, order.totalCents, order.id);
    // Só um status final não pago libera uma cobrança nova; qualquer outro (processing, action_required, created…)
    // ainda pode virar pago e bloqueia (CodeRabbit PR #50). O Pix ainda válido volta igual para quem pede Pix.
    if (PIX_FINAL_UNPAID.has(order.status)) return { kind: 'none' };
    if (method === 'card' || order.status !== 'action_required' || !fresh || !order.qrCode || !order.qrCodeBase64) throw busyError();
    const expiresAt = new Date(open.createdAt.getTime() + PIX_MINUTES * 60_000).toISOString();
    return { kind: 'reuse-pix', charge: { orderId: order.id, qrCode: order.qrCode, qrCodeBase64: order.qrCodeBase64, expiresAt, attemptId: order.id } };
  }

  /** A tentativa desta chave já foi resolvida por outro caminho (o aviso): retida vira 409, aplicada vira aprovação. */
  async function settledElsewhere(ops: AccountOps, key: string): Promise<{ kind: 'held' } | { kind: 'approved' } | null> {
    const attempt = await ops.openUpgrade();
    if (!attempt || attempt.method !== 'card' || attempt.attemptId !== key) return null;
    if (attempt.status === 'held') return { kind: 'held' };
    if (attempt.status === 'applied') return { kind: 'approved' };
    return null;
  }

  /** Pagamento anterior já pago sem o aviso: aplica agora, uma vez só (CodeRabbit PR #50). */
  async function reconcile(ops: AccountOps, mp: MercadoPagoClient, resourceId: string, paidCents: number | null, attemptId: string): Promise<Previous> {
    let result: 'applied' | 'duplicate' | 'held';
    try {
      result = await applyUpgrade(ops, mp, resourceId, paidCents, attemptId);
    } catch (err) {
      throw translate(err, UNAVAILABLE);
    }
    logUpgrade(result, 'reconcile', resourceId);
    return result === 'held' ? { kind: 'held' } : { kind: 'applied', attemptId };
  }

  /**
   * U3: aplica a diferença paga, sob a trava da conta e uma vez por pagamento. Confere de novo, na hora, se o upgrade
   * ainda vale e se o valor pago cobre a diferença de agora (que só diminui com o tempo); se não, registra para acerto
   * manual. No cartão, a assinatura do Mercado Pago vai para R$ 199,90 anual ANTES do Pro; se isso falhar, o erro sobe
   * e nada muda (o aviso volta e tenta de novo).
   */
  async function applyUpgrade(
    ops: AccountOps,
    mp: MercadoPagoClient,
    resourceId: string,
    paidCents: number | null,
    key: string | null = null,
  ): Promise<'applied' | 'duplicate' | 'held'> {
    if (await ops.upgradeHandled(resourceId)) return 'duplicate';
    const now = deps.clock();
    const sub = await ops.read();
    const offer = yearlyUpgradeOffer(sub, now);
    if (!sub || !offer || paidCents === null || paidCents < offer.amountCents) {
      await ops.holdUpgrade(resourceId, now, key);
      return 'held';
    }
    if (cardAgreement(sub)) {
      await mp.updatePreapproval(sub.providerRef, { amountCents: PLAN_PRICES_CENTS.pro.yearly, frequencyMonths: CYCLE_MONTHS.yearly });
    }
    return ops.applyUpgrade(resourceId, now, key);
  }

  function logUpgrade(result: 'applied' | 'duplicate' | 'held' | 'gone', type: string, resourceId: string): void {
    if (result === 'applied') deps.logger.info({ type, resourceId }, 'upgrade para o Pro anual aplicado');
    else if (result === 'duplicate') deps.logger.info({ type, resourceId }, 'Aviso repetido ignorado');
    else deps.logger.error({ type, resourceId, result }, 'diferença do upgrade paga e não aplicada: estornar ou acertar à mão (billing_events upgrade-held)');
  }

  /** Aviso de um pagamento avulso (a diferença do upgrade no cartão). Outros pagamentos não são nossos. */
  async function onPayment(id: string): Promise<void> {
    const mp = client();
    let payment;
    try {
      payment = await mp.getPayment(id);
    } catch (err) {
      // Pagamentos de outras integrações (ex.: os das orders) não existem nesta rota: nada a fazer.
      if (err instanceof MercadoPagoError && err.status === 404) return;
      throw err;
    }
    const match = UPGRADE_REF.exec(payment.externalReference ?? '');
    if (!match) return;
    if (payment.status !== 'approved') {
      if (payment.status === 'rejected' || payment.status === 'cancelled') {
        // O resumo passa a dizer "recusado" e a web volta o formulário (CodeRabbit PR #50).
        await deps.repo.withAccount(match[1]!.toLowerCase(), (ops) => ops.markUpgradeRejected({ paymentId: payment.id, key: match[2] ?? null }));
      }
      deps.logger.info({ paymentId: id, status: payment.status }, 'diferença do upgrade ainda não aprovada');
      return;
    }
    const paid = payment;
    // A chave da tentativa vem na referência externa: o aviso acha a tentativa mesmo se a resposta se perdeu.
    const key = match[2] ?? null;
    const result = (await deps.repo.withAccount(match[1]!.toLowerCase(), (ops) => applyUpgrade(ops, mp, paid.id, paid.amountCents, key))) ?? 'gone';
    logUpgrade(result, 'payment', id);
  }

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
      return;
    }
    if ((await cancelStray(client(), pre.id, userId)) !== 'canceled') return;
    // Sem dar 500 se a leitura falhar: no reenvio a assinatura já está cancelada, e nada seria lido. O log manda conferir.
    await holdChargesOf(client(), pre.id, userId).catch(() => undefined);
  }

  /** Conta excluída (não há trava a esperar): a assinatura é sobra dela, a não ser que esteja ligada a outra conta. */
  async function deletedAccountCharge(userId: string, preapprovalId: string): Promise<'stray' | 'foreign'> {
    if ((await deps.repo.find(userId))?.providerRef === preapprovalId) return 'stray';
    return (await deps.repo.isLinked(preapprovalId)) ? 'foreign' : 'stray';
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
        const done = await ops.activateCharge(pre.id, charge.id || id, { charged, periodEnd }, deps.clock());
        if (done !== 'other') return done;
        // Só é sobra nossa se a conta existe e a assinatura não é de outra; fora disso, não há o que estornar aqui.
        return (await ops.read()) && (await ops.linkOf(preapprovalId)) !== 'other' ? ('stray' as const) : ('foreign' as const);
      })) ?? (await deletedAccountCharge(userId, preapprovalId));
    if (result === 'unknown') deps.logger.error({ chargeId: id, preapprovalId }, 'cobrança aprovada que não bate com nenhuma conta ou preço');
    else if (result === 'foreign') deps.logger.warn({ chargeId: charge.id || id, userId, preapprovalId }, 'cobrança aprovada de uma assinatura que não é a da conta');
    else if (result === 'stray') {
      await holdStrayCharge(charge.id || id, userId, preapprovalId);
      // As outras cobranças dela, cujo aviso pode não ter chegado. Se a leitura falhar, o aviso volta e tenta de novo.
      if ((await cancelStray(mp, preapprovalId, userId)) === 'canceled') await holdChargesOf(mp, preapprovalId, userId, charge.id || id);
    }
    else if (result === 'released') deps.logger.warn({ chargeId: charge.id || id, userId, preapprovalId }, 'cobrança aplicada e retirada da lista de estorno: não estornar, o log anterior dela não vale mais');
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
    const upgrade = UPGRADE_REF.exec(order.externalReference ?? '');
    if (upgrade) {
      const mp = client();
      const result = (await deps.repo.withAccount(upgrade[1]!.toLowerCase(), (ops) => applyUpgrade(ops, mp, order.id, order.totalCents))) ?? 'gone';
      logUpgrade(result, 'order', id);
      return;
    }
    await applyPaidPix(order);
  }

  /** Aplica um Pix anual pago, uma vez por order: pelo aviso, ou na hora se a order já estava paga ao ser criada. */
  async function applyPaidPix(order: MpOrder): Promise<'applied' | 'duplicate' | 'held' | 'already-held' | 'gone' | 'unknown'> {
    const id = order.id;
    const match = PIX_REF.exec(order.externalReference ?? '');
    const plan = match?.[2]?.toLowerCase() as PaidPlan | undefined;
    if (!match || !plan || order.totalCents !== PLAN_PRICES_CENTS[plan].yearly) {
      deps.logger.error({ orderId: id }, 'Pix pago que não bate com nenhuma conta ou preço');
      return 'unknown';
    }
    const mp = client();
    // Sob a trava da conta: um cartão assinado depois de gerar este Pix é cancelado no Mercado Pago antes de o Pix
    // tomar o lugar dele (CodeRabbit PR #49). Se o cancelamento falhar, nada muda e o aviso volta (500); o pagamento
    // não se perde, porque a order continua paga e o reenvio a aplica.
    const result =
      (await deps.repo.withAccount(match[1]!.toLowerCase(), async (ops) => {
        // Já tratada: nada a fazer, e o cartão assinado depois não é tocado (CodeRabbit PR #49).
        const state = await ops.pixState(order.id);
        if (state) return state === 'held' ? ('already-held' as const) : ('duplicate' as const);
        const sub = await ops.read();
        if (sub?.status === 'courtesy') {
          await ops.holdPix(order.id, deps.clock());
          return 'held' as const;
        }
        if (sub && cardAgreement(sub)) {
          // Antes de cancelar e num commit próprio: se a API cair no meio, a cobrança do cartão não se perde.
          await deps.repo.noteCanceled(match[1]!.toLowerCase(), sub.providerRef, deps.clock());
          await cancelForWebhook(mp, sub.providerRef);
          await ops.markCanceled(sub.providerRef, deps.clock());
          deps.logger.info({ orderId: id, preapprovalId: sub.providerRef }, 'cartão cancelado para o Pix pago tomar o lugar');
        }
        return ops.applyPix(order.id, plan, deps.clock());
      })) ?? 'gone';
    if (result === 'gone') deps.logger.error({ orderId: id }, 'Pix pago de uma conta apagada: estornar pelo painel do Mercado Pago');
    else if (result === 'held') deps.logger.error({ orderId: id }, 'Pix pago de uma conta em cortesia: não aplicado; estornar ou acertar à mão (billing_events pix-held)');
    // Outro aviso da mesma order (outro evento ou outro x-request-id) chega aqui com o Pix já aplicado ou retido.
    else if (result === 'duplicate' || result === 'already-held') deps.logger.info({ type: 'order', resourceId: id }, 'Aviso repetido ignorado');
    else deps.logger.info({ orderId: id }, 'Pix anual aplicado');
    return result;
  }

  /** Order do Pix anual já paga: aplica na hora. `pending` só quando o aviso ainda pode aplicar (a falha foi passageira). */
  async function settlePix(userId: string, order: MpOrder): Promise<PixPaidDTO> {
    try {
      const result = await applyPaidPix(order);
      if (result === 'applied' || result === 'duplicate') return { status: 'approved', attemptId: order.id };
      return { status: 'held', attemptId: order.id, detail: PIX_HELD_MESSAGE };
    } catch (err) {
      // Nada mudou aqui: o aviso da order aplica depois, ou a próxima vez que a pessoa gerar o Pix.
      deps.logger.error({ userId, orderId: order.id, err: err instanceof Error ? err.message : String(err) }, 'Pix pago e ainda não aplicado; o aviso tenta de novo');
      return { status: 'pending', attemptId: order.id };
    }
  }

  /**
   * A order anterior da conta, antes de criar outra: paga é aplicada; a do mesmo plano e no prazo volta com o QR; a de
   * outro plano, ou vencida, é cancelada. Nulo = encerrada sem pagamento, pode criar. Se ela ainda pode ser paga, lança.
   */
  async function previousPix(mp: MercadoPagoClient, userId: string, open: OpenPix, plan: PaidPlan): Promise<PixChargeDTO | PixPaidDTO | null> {
    const expiresAt = new Date(open.createdAt.getTime() + PIX_MINUTES * 60_000);
    const reusable = open.plan === plan && expiresAt > deps.clock();
    const order = await callMp(() => mp.getOrder(open.orderId), UNAVAILABLE);
    let outcome = readPix(order);
    if (reusable) outcome ??= await resolvePix(mp, order);
    else if (!outcome || outcome.kind === 'qr') {
      outcome = await closePix(mp, order.id, async () => readPix(await callMp(() => mp.getOrder(order.id), UNAVAILABLE)));
      if (outcome?.kind === 'closed') deps.logger.info({ userId, orderId: order.id }, 'Pix anterior cancelado para gerar outro');
    }
    if (outcome?.kind === 'closed') return null;
    if (outcome?.kind === 'paid') return settlePix(userId, outcome.order);
    if (reusable && outcome?.kind === 'qr') return { orderId: order.id, qrCode: outcome.qrCode, qrCodeBase64: outcome.qrCodeBase64, expiresAt: expiresAt.toISOString() };
    deps.logger.warn({ userId, orderId: order.id }, 'Pix anterior ainda aberto e não cancelado: nenhum outro foi criado');
    throw new ConflictError(PIX_BUSY);
  }

  /** A order do Pix da diferença, já gravada como tentativa: o QR, ou o Pro na hora se ela já estiver paga. */
  async function finishUpgradePix(
    claims: AuthClaims,
    mp: MercadoPagoClient,
    created: { order: MpOrder; expiresAt: string; amountCents: number },
  ): Promise<{ kind: 'pix'; charge: UpgradePixDTO } | { kind: 'card'; result: CardUpgradeDTO }> {
    const orderId = created.order.id;
    const outcome = await resolvePix(mp, created.order);
    if (outcome.kind === 'qr') {
      deps.logger.info({ userId: claims.userId, orderId, amountCents: created.amountCents }, 'Pix da diferença do upgrade gerado');
      return { kind: 'pix', charge: { orderId, qrCode: outcome.qrCode, qrCodeBase64: outcome.qrCodeBase64, expiresAt: created.expiresAt, attemptId: orderId } };
    }
    if (outcome.kind === 'paid') {
      const { order } = outcome;
      let result: 'applied' | 'duplicate' | 'held';
      try {
        result = await locked(claims, async (ops) => {
          const done = await applyUpgrade(ops, mp, order.id, order.totalCents);
          // O aviso chegou antes: vale o que ele decidiu, que também pode ter sido reter.
          return done === 'duplicate' && (await ops.openUpgrade())?.status === 'held' ? 'held' : done;
        });
      } catch (err) {
        deps.logger.error({ userId: claims.userId, orderId, err: err instanceof Error ? err.message : String(err) }, 'upgrade pago no Pix e ainda não aplicado; o aviso tenta de novo');
        return { kind: 'card', result: { status: 'pending', attemptId: orderId } };
      }
      logUpgrade(result, 'order', orderId);
      if (result === 'held') throw heldError();
      return { kind: 'card', result: { status: 'approved', attemptId: orderId } };
    }
    if (outcome.kind === 'closed') await locked(claims, (ops) => ops.markUpgradeRejected({ paymentId: orderId }, 'failed'));
    throw new ServiceUnavailableError(UNAVAILABLE);
  }

  /**
   * As cobranças aprovadas de uma sobra cancelada pela tentativa seguinte, pelo aviso ou pela rotina (o aviso delas pode
   * nunca ter chegado). Depois do cancelamento, para nenhuma cobrança nova ficar de fora, e fora da trava da conta. Se a
   * leitura falhar, a rotina diária tenta de novo por 48 h (`noteCanceled`). `except`: a que já foi registrada.
   */
  async function holdChargesOf(mp: MercadoPagoClient, preapprovalId: string, userId: string, except?: string): Promise<void> {
    try {
      for (const charge of await mp.listCharges(preapprovalId)) {
        if (charge.paymentStatus === 'approved' && charge.id !== except) await holdStrayCharge(charge.id, userId, preapprovalId);
      }
    } catch (err) {
      deps.logger.error({ userId, preapprovalId }, 'assinatura que sobrou: não foi possível registrar as cobranças dela: conferir e estornar pelo painel do Mercado Pago');
      throw err;
    }
  }

  /**
   * A assinatura anterior da conta, depois de a nova estar gravada: cancela e registra o que ela cobrou sem dar acesso.
   * Nunca lança: a nova já vale, e se isto falhar o aviso ou a rotina diária cancela a anterior, que virou sobra.
   */
  async function cancelReplaced(mp: MercadoPagoClient, userId: string, preapprovalId: string): Promise<void> {
    try {
      if ((await cancelStray(mp, preapprovalId, userId)) !== 'canceled') return;
    } catch (err) {
      const reason = err instanceof MercadoPagoError ? { status: err.status, code: err.code, detail: err.detail } : { name: err instanceof Error ? err.name : undefined };
      deps.logger.error({ ...reason, userId, preapprovalId }, 'a assinatura nova vale, mas cancelar a anterior falhou: a rotina diária tenta de novo');
      return;
    }
    // A falha já está no log.
    await holdChargesOf(mp, preapprovalId, userId).catch(() => undefined);
  }

  /**
   * As assinaturas vivas de uma conta que está sendo excluída, com a atual por último. Três fontes: a busca, a atual e as
   * anotadas. Quem já tentou assinar pode ter uma sobra com um e-mail antigo, que ninguém anotou: a busca olha todas,
   * sem o filtro. Sem tentativa gravada, a busca é pelo e-mail de hoje (sem login, também olha todas). As que
   * a busca não mostrou são lidas pelo id, menos as que uma tentativa anterior já conferiu como canceladas. A que está ligada a outra conta fica de fora. Lança se não conseguir conferir
   * tudo.
   */
  async function liveBeforeDelete(mp: MercadoPagoClient, userId: string, current: string | null, checkTime: () => void): Promise<string[]> {
    const email = (await deps.repo.hasAttempt(userId)) ? null : (deps.testPayerEmail ?? (await deps.accountEmail?.(userId)) ?? null);
    const found = await mp.listLivePreapprovals(email?.trim().toLowerCase() || undefined);
    const live = new Set(found.filter((p) => p.externalReference?.toLowerCase() === userId.toLowerCase()).map((p) => p.id));
    for (const id of new Set([...(await deps.repo.notedOf(userId)), ...(current ? [current] : [])])) {
      if (live.has(id)) continue;
      checkTime();
      const pre = await mp.getPreapproval(id).catch((err: unknown) => {
        if (err instanceof MercadoPagoError && err.status === 404) return null;
        throw err;
      });
      if (pre && isLiveStatus(pre.status)) live.add(id);
      // Uma a uma: se o tempo acabar, a tentativa seguinte continua daqui.
      if (pre && isCanceledStatus(pre.status)) await deps.repo.noteClosed(userId, id, deps.clock());
    }
    const mine: string[] = [];
    for (const id of live) if (id !== current && !(await deps.repo.isLinked(id))) mine.push(id);
    return current && live.has(current) ? [...mine, current] : mine;
  }

  const HANDLERS: Record<string, (id: string) => Promise<void>> = {
    subscription_preapproval: onPreapproval,
    subscription_authorized_payment: onAuthorizedPayment,
    order: onOrder,
    payment: onPayment,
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
      // Antes da trava e num commit próprio: o que for criado lá sempre deixa rastro aqui. Uma exclusão que passe na frente
      // barra a criação (a trava lê a marca); uma que venha depois já lê o rastro.
      await deps.repo.noteAttempt(claims.userId, deps.clock());
      // A assinatura criada no Mercado Pago, até a gravação aqui dar certo (compensação, CodeRabbit PR #49).
      let created: string | null = null;
      // As que sobraram de tentativas anteriores: as cobranças delas são registradas no fim, dando certo ou não.
      const strays: string[] = [];
      const timeoutMs = deps.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS;
      // Contado antes de pedir a trava: a espera por ela também gasta o limite.
      const deadline = Date.now() + timeoutMs;
      // Tudo sob a trava da conta (Review Focus 4). Um erro aqui dentro desfaz a reserva do teste.
      const done = await locked(claims, async (ops) => {
        const sub = await ops.read();
        if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
        if (sub.status !== 'incomplete' && sub.status !== 'expired') {
          throw new ConflictError('Sua conta já tem um plano. Para mudar, use "Trocar plano" no Perfil.');
        }
        const now = deps.clock();
        const trial = sub.status === 'incomplete' && (hash === null || (await ops.claimTrial(hash, now)));
        const startDate = trial ? trialEndFrom(now) : null;
        const linked: { status?: string } = {};
        const pre = await createOnce(ops, mp, {
          userId: claims.userId, plan: input.plan, cycle: input.cycle, cardTokenId: input.cardToken, payerEmail: email, startDate, backUrl: `${deps.webOrigin}/perfil`,
        }, deadline, strays, linked);
        created = pre.id;
        await ops.saveCard({ trialEndsAt: startDate, plan: input.plan, cycle: input.cycle, providerRef: pre.id, cardLast4: input.cardLast4 ?? null });
        // A anterior da conta (ex.: expirada aguardando a primeira cobrança) sai depois de esta gravação valer: com o cartão
        // novo recusado, a pessoa continua com ela. A pausada fica como está, porque não cobra; a rotina diária a cancela.
        const oldRef = sub.paymentMethod === 'card' ? sub.providerRef : null;
        // Também a pausada: a exclusão da conta a acha por aqui, mesmo se a pessoa trocar de e-mail.
        if (oldRef) await ops.noteCanceled(oldRef, now);
        // Já cancelada aqui e fora da busca: não há o que cancelar. Na busca, foi retomada lá e ainda cobra.
        const replaced = linked.status !== 'paused' && (linked.status || cardAgreement(sub)) ? oldRef : null;
        return { preapprovalId: pre.id, trial, replaced };
      }, { timeoutMs }).catch(async (err: unknown) => {
        // Criada lá e não gravada aqui (ou o commit falhou): cancela lá, para não sobrar uma recorrência sem conta.
        if (created) await compensate(mp, claims.userId, created);
        throw err;
      }).finally(async () => {
        // Fora da trava. A falha já está no log e não muda a resposta de assinar.
        for (const id of strays) await holdChargesOf(mp, id, claims.userId).catch(() => undefined);
      });
      deps.logger.info({ userId: claims.userId, ...done }, 'assinatura no cartão criada');
      if (done.replaced) await cancelReplaced(mp, claims.userId, done.replaced);
    },

    /**
     * M4: QR code do Pix anual. O estado muda com o aviso de pagamento aprovado, ou aqui mesmo se a order já estiver
     * paga antes de o QR aparecer: aí a resposta é `{ status }`, e nunca um erro que levaria a pessoa a pagar de novo.
     * Uma order por vez em cada conta: gerar de novo, ou recarregar a página, volta para a que ainda pode ser paga.
     */
    async pix(claims: AuthClaims, input: PixInput): Promise<PixChargeDTO | PixPaidDTO> {
      const mp = payingClient();
      const email = payerEmail(claims);
      /** Orders anteriores que esta chamada já viu encerradas sem pagamento. */
      const closed = new Set<string>();
      // A anterior é resolvida fora da trava (a espera e a aplicação a pegam). Voltando para ela, tudo é conferido de
      // novo: outro clique pode ter criado uma order no meio, e aí é essa que vale.
      for (let round = 0; round < 3; round++) {
        // Sob a trava da conta: um Pix não nasce no meio de uma assinatura no cartão sendo criada (CodeRabbit PR #49).
        const step = await locked(claims, async (ops) => {
          const sub = await ops.read();
          if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
          if (cardLive(sub)) throw new ConflictError('Sua assinatura é no cartão. Para pagar no Pix, cancele a assinatura no Perfil primeiro.');
          if (sub.status === 'courtesy') throw new ConflictError('Sua conta já tem o Pro de cortesia.');
          const open = await ops.openPix();
          // Já aplicada: gerar de novo é a renovação.
          if (open && !closed.has(open.orderId) && (await ops.pixState(open.orderId)) !== 'applied') return { open };
          const order = await callMp(
            () =>
              mp.createPixOrder({
                userId: claims.userId, plan: input.plan, payerEmail: email, idempotencyKey: randomUUID(),
                // Só no sandbox: o nome APRO faz o Mercado Pago aprovar o Pix de teste sozinho.
                ...(deps.testPayerEmail ? { payerFirstName: 'APRO' } : {}),
              }),
            'Não foi possível gerar o Pix agora. Tente de novo em alguns minutos.',
          );
          // Gravada antes de esperar pelo QR, e o prazo conta daqui.
          const now = deps.clock();
          await ops.startPix(order.id, input.plan, now);
          return { order, expiresAt: new Date(now.getTime() + PIX_MINUTES * 60_000).toISOString() };
        });
        if (step.open) {
          const previous = await previousPix(mp, claims.userId, step.open, input.plan);
          if (previous) return previous;
          closed.add(step.open.orderId);
          continue;
        }
        const { order, expiresAt } = step;
        const outcome = await resolvePix(mp, order);
        if (outcome.kind === 'paid') return settlePix(claims.userId, outcome.order);
        if (outcome.kind !== 'qr') throw new ServiceUnavailableError(UNAVAILABLE);
        deps.logger.info({ userId: claims.userId, orderId: order.id }, 'Pix anual gerado');
        return { orderId: order.id, qrCode: outcome.qrCode, qrCodeBase64: outcome.qrCodeBase64, expiresAt };
      }
      throw new ConflictError(PIX_BUSY);
    },

    /**
     * M7: upgrade Essencial → Pro vale na hora; downgrade e troca de ciclo entram na renovação. O valor (e a
     * frequência) da assinatura no Mercado Pago muda já, e por isso vale a partir da próxima cobrança. No teste, tudo
     * vale na hora.
     */
    /**
     * Sub-projeto 26 (U1, U2, U4, U9): inicia o upgrade Essencial anual -> Pro anual pagando só a diferença. Pix: devolve
     * o QR da order (vale 30 min) e nada muda até o aviso. Cartão: pagamento avulso com o token do Brick; aprovado, aplica
     * aqui mesmo, sob a trava; pendente (ou o Mercado Pago falhou ao reajustar a assinatura), o aviso aplica depois.
     */
    async upgrade(claims: AuthClaims, input: UpgradeInput): Promise<{ kind: 'pix'; charge: UpgradePixDTO } | { kind: 'card'; result: CardUpgradeDTO }> {
      const mp = payingClient();
      const email = payerEmail(claims);
      const ref = `upg_${claims.userId}`;
      // Fase A (sob a trava): confere a oferta e a tentativa anterior; no Pix, cria a order; no cartão, grava a tentativa
      // com a chave de idempotência ANTES de cobrar, num commit próprio (CodeRabbit PR #50).
      const first = await locked(claims, async (ops) => {
        if (!yearlyUpgradeOffer(await ops.read(), deps.clock())) throw new ConflictError(UPGRADE_UNAVAILABLE);
        // A web retoma uma tentativa mandando o attemptId dela. A identidade é conferida ANTES de qualquer reconciliação:
        // se não é a tentativa aberta, 409 sem tocar em nada; se é, o que a reconciliação decidir (Pro aplicado ou retido)
        // vira a resposta, sem rollback (CodeRabbit PR #50).
        const changed = () => new ConflictError('Essa tentativa de pagamento mudou. Recarregue a página e tente de novo.', { code: UPGRADE_ATTEMPT_CHANGED });
        const resuming = input.method === 'card' ? input.attemptId : undefined;
        if (resuming && (await ops.openUpgrade())?.attemptId !== resuming) throw changed();
        const prev = await previousAttempt(ops, mp, input.method);
        if (resuming && prev.kind !== 'applied' && prev.kind !== 'held' && !(prev.kind === 'reuse-key' && prev.key === resuming)) throw changed();
        if (prev.kind === 'applied' || prev.kind === 'held') return prev;
        if (prev.kind === 'reuse-pix') return { kind: 'pix' as const, charge: prev.charge };
        const offer = yearlyUpgradeOffer(await ops.read(), deps.clock());
        if (!offer) throw new ConflictError(UPGRADE_UNAVAILABLE);
        if (input.method === 'pix') {
          const order = await callMp(
            () =>
              mp.createPixOrder({
                userId: claims.userId, plan: 'pro', payerEmail: email, idempotencyKey: randomUUID(), amountCents: offer.amountCents, externalReference: ref,
                ...(deps.testPayerEmail ? { payerFirstName: 'APRO' } : {}),
              }),
            'Não foi possível gerar o Pix agora. Tente de novo em alguns minutos.',
          );
          // Gravada antes de esperar pelo QR: se a order ficar aberta, o próximo clique a encontra em vez de criar outra.
          await ops.startPixAttempt(order.id, deps.clock());
          const expiresAt = new Date(deps.clock().getTime() + PIX_MINUTES * 60_000).toISOString();
          return { kind: 'pix-created' as const, order, expiresAt, amountCents: offer.amountCents };
        }
        const key = prev.kind === 'reuse-key' ? prev.key : randomUUID();
        if (prev.kind !== 'reuse-key') await ops.startCardAttempt(key, deps.clock());
        return { kind: 'charge' as const, key };
      });
      if (first.kind === 'applied') return { kind: 'card', result: { status: 'approved', attemptId: first.attemptId } };
      if (first.kind === 'held') throw heldError();
      if (first.kind === 'pix') return first;
      if (first.kind === 'pix-created') return finishUpgradePix(claims, mp, first);
      const { key } = first;

      // Fase B (sob a trava): a cobrança com a chave gravada. Uma nova tentativa depois de uma resposta perdida usa a
      // mesma chave, e o Mercado Pago devolve o mesmo pagamento em vez de cobrar de novo.
      const card = input as Extract<UpgradeInput, { method: 'card' }>;
      const second = await locked(claims, async (ops) => {
        const now = deps.clock();
        const offer = yearlyUpgradeOffer(await ops.read(), now);
        if (!offer) {
          // A oferta sumiu entre as fases. Se o aviso já resolveu esta tentativa, a resposta segue o que ele decidiu
          // (CodeRabbit PR #50).
          if (!(await ops.settleCardAttempt(key, 'rejected', null, now))) {
            const resolved = await settledElsewhere(ops, key);
            if (resolved) return resolved;
          }
          return { kind: 'unavailable' as const };
        }
        let payment;
        try {
          payment = await mp.createPayment({
            amountCents: offer.amountCents, cardToken: card.cardToken, paymentMethodId: card.paymentMethodId, payerEmail: email,
            externalReference: `${ref}_${key}`, description: 'FinControl: upgrade para o Pro anual', idempotencyKey: key,
          });
        } catch (err) {
          // 4xx (recusa do cartão ou erro nosso): nada foi cobrado e a próxima tentativa usa uma chave nova. Resultado desconhecido (5xx,
          // rede): a tentativa fica, com a mesma chave.
          if (err instanceof MercadoPagoError && err.refused) await ops.settleCardAttempt(key, err.cardRejected ? 'rejected' : 'failed', null, now);
          return { kind: 'error' as const, err };
        }
        if (payment.status === 'rejected' || payment.status === 'cancelled') {
          // Só na tentativa desta chave (compare-and-set): uma resposta atrasada não apaga uma tentativa mais nova.
          if (!(await ops.settleCardAttempt(key, 'rejected', payment.id, now))) {
            const resolved = await settledElsewhere(ops, key);
            if (resolved) return resolved;
          }
          return { kind: 'refused' as const };
        }
        // Se o aviso já resolveu a tentativa desta chave (retida ou aplicada), a resposta segue o que ele decidiu
        // (CodeRabbit PR #50).
        if (!(await ops.settleCardAttempt(key, 'pending', payment.id, now))) {
          const resolved = await settledElsewhere(ops, key);
          if (resolved) return resolved;
        }
        if (payment.status !== 'approved') return { kind: 'pending' as const };
        try {
          const result = await applyUpgrade(ops, mp, payment.id, payment.amountCents, key);
          logUpgrade(result, 'payment', payment.id);
          // Item C do QA: aprovado e não aplicado é um erro claro (o 409 sai depois do commit, para o registro ficar).
          return result === 'held' ? { kind: 'held' as const } : { kind: 'approved' as const };
        } catch (err) {
          // Pago, mas o reajuste da assinatura falhou: nada mudou aqui, e o aviso do pagamento aplica depois.
          deps.logger.error(
            { userId: claims.userId, paymentId: payment.id, err: err instanceof Error ? err.message : String(err) },
            'upgrade pago e ainda não aplicado; o aviso tenta de novo',
          );
          return { kind: 'pending' as const };
        }
      });
      if (second.kind === 'approved') return { kind: 'card', result: { status: 'approved', attemptId: key } };
      if (second.kind === 'pending') return { kind: 'card', result: { status: 'pending', attemptId: key } };
      if (second.kind === 'held') throw heldError();
      if (second.kind === 'unavailable') throw new ConflictError(UPGRADE_UNAVAILABLE);
      if (second.kind === 'refused') throw new UnprocessableError(REFUSED);
      throw translateCard(second.err, UPGRADE_FAILED);
    },

    async change(claims: AuthClaims, input: ChangePlanInput): Promise<void> {
      const mp = client();
      // Leitura → Mercado Pago → gravação sob a trava da conta: duas trocas seguidas não se cruzam (CodeRabbit PR #49).
      await locked(claims, async (ops) => {
        const sub = liveCard(await ops.read());
        const nowPlan: PaidPlan = sub.plan ?? 'essential';
        const nowCycle: BillingCycle = sub.billingCycle ?? 'monthly';
        const target = { plan: sub.pendingPlan ?? nowPlan, cycle: sub.pendingCycle ?? nowCycle };
        if (target.plan === input.plan && target.cycle === input.cycle) return;
        // Sub-projeto 26: no Essencial anual em vigor, o Pro anual na hora é pelo upgrade, pagando a diferença (U1);
        // sem a oferta (menos de 1 dia), fica agendado para a renovação, como o Pro mensal (U7).
        if (sub.status !== 'trial' && input.plan === 'pro' && input.cycle === 'yearly' && yearlyUpgradeOffer(sub, deps.clock())) {
          throw new ConflictError('Para mudar para o Pro anual agora, pague só a diferença dos dias que faltam em "Mudar para o Pro".');
        }
        await callMp(
          () => mp.updatePreapproval(sub.providerRef, { amountCents: PLAN_PRICES_CENTS[input.plan][input.cycle], frequencyMonths: CYCLE_MONTHS[input.cycle] }),
          'Não foi possível mudar o plano agora. Tente de novo em alguns minutos.',
        );
        let data: { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null };
        if (sub.status === 'trial') {
          data = { plan: input.plan, cycle: input.cycle, pendingPlan: null, pendingCycle: null };
        } else {
          // Pro na hora só no mensal (U6); no anual, o upgrade é pago à parte (U1) ou entra na renovação (U7).
          const plan: PaidPlan = input.plan === 'pro' && nowCycle === 'monthly' ? 'pro' : nowPlan;
          data = { plan, cycle: nowCycle, pendingPlan: input.plan === plan ? null : input.plan, pendingCycle: input.cycle === nowCycle ? null : input.cycle };
        }
        if (!(await ops.applyChange(sub.providerRef, data))) throw new ConflictError('Sua assinatura mudou. Recarregue a página.');
      });
    },

    /**
     * Rotina diária: cancela no Mercado Pago as assinaturas nossas que não são de nenhuma conta (a resposta da criação
     * se perdeu, a pessoa desistiu e o aviso não chegou) e registra para estorno o que elas já cobraram. Vale também com
     * `BILLING_ENFORCED` desligado. Uma falha não para as outras nem a rotina. As com referência de conta vêm primeiro.
     * Em ordem de id, e a rodada que para por falta de tempo guarda onde parou: a seguinte continua dali, e todas são
     * vistas em algumas rodadas.
     *
     * Depois, com limite de tempo, relê as cobranças do que cancelamos nas últimas 48 h, para a API que caiu entre
     * cancelar e registrar, começando pela que espera há mais tempo. A que ainda está ligada a uma conta fica de fora: o aviso ainda pode aplicar a cobrança dela.
     */
    async sweepStrays(): Promise<{ canceled: number; unknown: number; failed: number }> {
      const out = { canceled: 0, unknown: 0, failed: 0 };
      const { mp } = deps;
      if (!mp) return out;
      let live: MpPreapproval[] = [];
      try {
        live = await mp.listLivePreapprovals();
      } catch (err) {
        deps.logger.error({ err }, 'rotina diária: não foi possível listar as assinaturas do Mercado Pago');
        out.failed += 1;
      }
      /** As canceladas agora: as cobranças delas são lidas aqui mesmo. */
      const done = new Set<string>();
      const hasAccount = (p: MpPreapproval) => !!p.externalReference && UUID.test(p.externalReference);
      const known = live.filter(hasAccount);
      const unreferenced = live.filter((p) => !hasAccount(p));
      const startedAt = Date.now();
      const limit = deps.sweepLimitMs ?? SWEEP_LIMIT_MS;
      const sweep = async (group: SweepGroup, list: MpPreapproval[], until: number): Promise<void> => {
        if (list.length === 0) return;
        const cursor = await deps.repo.sweepCursor(group).catch((err: unknown) => {
          deps.logger.error({ err, group }, 'rotina diária: não foi possível ler onde a varredura parou; começa do início');
          return null;
        });
        const sorted = [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
        // A do ponto de parada pode já ter saído da lista: vale a seguinte. Nenhuma depois dela: volta ao início.
        const from = Math.max(0, cursor === null ? 0 : sorted.findIndex((p) => p.id >= cursor));
        const queue = [...sorted.slice(from), ...sorted.slice(0, from)];
        let next: string | null = null;
        for (const [i, { id: preapprovalId, externalReference }] of queue.entries()) {
          // Antes de tudo: com muitas contas, só conferir no banco de quem é cada uma já pode passar do tempo.
          if (Date.now() >= until) {
            next = preapprovalId;
            out.failed += 1;
            deps.logger.error({ group, left: queue.length - i }, 'rotina diária: acabou o tempo para conferir as assinaturas vivas; a próxima continua de onde esta parou');
            break;
          }
          try {
            if (await deps.repo.isLinked(preapprovalId)) continue;
            // A busca pode mostrar como viva uma já cancelada: vale o estado lido pelo id.
            if (isCanceledStatus((await mp.getPreapproval(preapprovalId)).status)) continue;
            if (group === 'unreferenced') {
              deps.logger.warn({ preapprovalId }, 'assinatura viva sem referência de conta: conferir no painel do Mercado Pago');
              out.unknown += 1;
              continue;
            }
            const userId = externalReference!.toLowerCase();
            const result = await cancelStray(mp, preapprovalId, userId);
            if (result !== 'linked') out[result] += 1;
            if (result !== 'canceled') continue;
            done.add(preapprovalId);
            await holdChargesOf(mp, preapprovalId, userId);
          } catch (err) {
            out.failed += 1;
            deps.logger.error({ err, preapprovalId }, 'rotina diária: falha ao cancelar a assinatura sem conta');
          }
        }
        if (next === cursor) return;
        await deps.repo.saveSweepCursor(group, next, deps.clock()).catch((err: unknown) => {
          out.failed += 1;
          deps.logger.error({ err, group }, 'rotina diária: não foi possível guardar onde a varredura parou');
        });
      };
      await sweep('known', known, startedAt + limit * (unreferenced.length > 0 ? SWEEP_KNOWN_SHARE : 1));
      await sweep('unreferenced', unreferenced, startedAt + limit);
      try {
        const noted = (await deps.repo.canceledSince(new Date(deps.clock().getTime() - CANCELED_WINDOW_MS))).filter((n) => !done.has(n.preapprovalId));
        const until = Date.now() + (deps.rereadLimitMs ?? REREAD_LIMIT_MS);
        for (const [i, { userId, preapprovalId }] of noted.entries()) {
          if (Date.now() >= until) {
            const left = noted.length - i;
            out.failed += left;
            deps.logger.error({ left }, 'rotina diária: acabou o tempo para reler as cobranças das assinaturas canceladas; o resto fica para a próxima');
            break;
          }
          try {
            // A ainda ligada não perde a vez: quando sair da conta, é lida logo.
            if (await deps.repo.isLinked(preapprovalId)) continue;
            await holdChargesOf(mp, preapprovalId, userId).finally(() => deps.repo.noteReread(preapprovalId, deps.clock()));
          } catch {
            // `holdChargesOf` já registrou no log; as outras seguem.
            out.failed += 1;
          }
        }
      } catch (err) {
        out.failed += 1;
        deps.logger.error({ err }, 'rotina diária: não foi possível ler as assinaturas canceladas nas últimas 48 h');
      }
      return out;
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
        await ops.noteCanceled(sub.providerRef, deps.clock());
        return sub.providerRef;
      });
      deps.logger.info({ userId: claims.userId, preapprovalId: ref }, 'assinatura cancelada pela pessoa');
    },

    /**
     * Antes de apagar a conta (pela pessoa ou pela rotina): todas as assinaturas vivas dela são canceladas no Mercado
     * Pago, não só a atual, para nenhuma conta apagada continuar sendo cobrada. Quem não tem nenhum rastro de cobrança
     * não depende do Mercado Pago: nada é chamado (LGPD). Sem conseguir, lança `ServiceUnavailableError`, e a exclusão
     * fica pendente para a rotina diária. A atual sai por último. Se só faltou apagar os dados, não há mais nada a
     * cancelar, e o Mercado Pago não é chamado. Devolve se conferiu tudo no Mercado Pago agora: só então vale anotar
     * que o login saiu (`noteLoginDeleted`).
     */
    async cancelBeforeDelete(userId: string): Promise<boolean> {
      const sub = await deps.repo.find(userId);
      if (!sub) return false;
      const current = (sub.paymentMethod === 'card' && sub.providerRef) || null;
      if (await deps.repo.isLoginDeleted(userId)) {
        // Só no banco: as 48 h da releitura contam de quando os dados saem, não da primeira tentativa.
        if (current) await deps.repo.noteCanceled(userId, current, deps.clock());
        return false;
      }
      // Sem o Mercado Pago configurado, só impedem a exclusão uma assinatura em vigor e uma anotada: o cancelamento
      // dela pode ter falhado, e sem ele não dá para conferir.
      if (!deps.mp && !cardAgreement(sub) && (await deps.repo.notedOf(userId)).length === 0) return false;
      if (!sub.providerRef && !(await deps.repo.hasTrace(userId))) return false;
      const until = Date.now() + DELETE_LIMIT_MS;
      const checkTime = () => {
        if (Date.now() >= until) throw new Error('acabou o tempo para cancelar as assinaturas da conta');
      };
      let preapprovalId = current;
      try {
        const mp = client();
        // Também a já cancelada: sem a conta, a rotina diária procura uma cobrança dela que tenha ficado sem aviso.
        if (current) await deps.repo.noteCanceled(userId, current, deps.clock());
        for (const id of await liveBeforeDelete(mp, userId, current, checkTime)) {
          checkTime();
          preapprovalId = id;
          await deps.repo.noteCanceled(userId, id, deps.clock());
          await cancelRemote(mp, id, UNAVAILABLE);
          await deps.repo.noteClosed(userId, id, deps.clock());
          if (id === current) await deps.repo.recordCanceled(userId, id, deps.clock());
          deps.logger.info({ userId, preapprovalId: id }, 'assinatura cancelada antes de apagar a conta');
        }
        return true;
      } catch (err) {
        const reason = err instanceof MercadoPagoError ? { status: err.status, code: err.code } : { name: err instanceof Error ? err.name : undefined };
        deps.logger.error({ ...reason, userId, preapprovalId }, 'não foi possível cancelar as assinaturas antes de apagar a conta');
        throw new ServiceUnavailableError('Não foi possível cancelar sua assinatura agora. Tente de novo em alguns minutos.');
      }
    },

    /** O login acabou de sair, com tudo conferido por `cancelBeforeDelete`: se a exclusão parar nos dados, a rotina termina sem o Mercado Pago. */
    async noteLoginDeleted(userId: string): Promise<void> {
      await deps.repo.noteLoginDeleted(userId, deps.clock());
    },

    /** M8: troca o cartão da assinatura (token novo de uso único). */
    async card(claims: AuthClaims, input: CardInput): Promise<void> {
      const mp = client();
      await locked(claims, async (ops) => {
        const sub = liveCard(await ops.read());
        await mp.updatePreapproval(sub.providerRef, { cardTokenId: input.cardToken }).catch((err: unknown) => {
          throw translateCard(err, CARD_FAILED);
        });
        await ops.setCard(sub.providerRef, input.cardLast4 ?? null);
      });
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
