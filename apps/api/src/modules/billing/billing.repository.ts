import type { BillingCycle, PaidPlan } from '@fincontrol/shared';
import { addMonthsUtc, type SubscriptionState } from '../../domain/plans';
import type { Db, DbClient } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';

const SELECT = {
  status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true, createdAt: true,
  providerRef: true, paymentMethod: true, cardLast4: true, pendingPlan: true, pendingCycle: true, pendingFrom: true, canceledAt: true,
} as const;

type PlanChange = { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null };

/** O que as ações da pessoa fazem dentro da trava da conta (leitura → Mercado Pago → gravação). */
export type AccountOps = {
  read(): Promise<SubscriptionState | null>;
  /** De quem é esta assinatura do Mercado Pago, lido na própria transação (sem pedir outra conexão com a trava na mão). */
  linkOf(providerRef: string): Promise<'mine' | 'other' | 'none'>;
  /** Reserva o teste do e-mail. Falso se o e-mail já testou. */
  claimTrial(emailHash: string, now: Date): Promise<boolean>;
  /** Com `trialEndsAt`, vira `trial`; sem, fica como está até o aviso da primeira cobrança. */
  saveCard(data: { trialEndsAt: Date | null; plan: PaidPlan; cycle: BillingCycle; providerRef: string; cardLast4: string | null }): Promise<void>;
  /** M7: plano e ciclo de agora e o que entra na renovação. Só na assinatura do cartão que ainda é a da conta. */
  applyChange(providerRef: string, data: PlanChange): Promise<boolean>;
  /** M6 e M8: cancelada; o acesso segue até o fim do período (a rotina diária expira depois). */
  markCanceled(providerRef: string, now: Date): Promise<boolean>;
  setCard(providerRef: string, cardLast4: string | null): Promise<boolean>;
  /**
   * Cobrança do cartão aprovada (CodeRabbit PR #49): `active` e o período até a próxima cobrança, nunca para trás. O
   * plano e o ciclo vêm do que foi cobrado (`charged`): se batem com o que a conta espera (a troca agendada, ou o plano
   * de agora), entram e a troca sai; se não batem, houve uma mudança depois desta cobrança (ex.: upgrade na hora), e ela
   * fica. Cada cobrança vale uma vez (`charge-applied:<id>`). Só a assinatura que é a da conta. A cobrança que estava na
   * lista de estorno (`charge-held:<id>`: chegou durante uma exclusão de conta que falhou) sai dela, e a resposta é
   * `released`: aplicada (agora ou antes), e o log antigo que manda estornar não vale mais.
   */
  activateCharge(
    providerRef: string,
    chargeId: string,
    data: { charged: { plan: PaidPlan; cycle: BillingCycle }; periodEnd: Date },
    now: Date,
  ): Promise<'applied' | 'released' | 'duplicate' | 'other'>;
  /** O `noteCanceled` do repositório na própria transação: a pessoa cancelou, ou outra assinatura tomou o lugar. */
  noteCanceled(preapprovalId: string, now: Date): Promise<void>;
  /** Como esta order de Pix já foi tratada: aplicada, guardada para tratamento manual, ou nulo se ainda não foi. */
  pixState(orderId: string): Promise<'applied' | 'held' | null>;
  /**
   * A última order do Pix anual criada para a conta, em `billing_events` (`pix-open:<conta>`, `resource_id` = a order),
   * para não criar outra enquanto ela pode ser paga ou já foi paga e não aplicada.
   */
  openPix(): Promise<OpenPix | null>;
  startPix(orderId: string, plan: PaidPlan, now: Date): Promise<void>;
  /**
   * Pix pago que não pode virar acesso agora (conta em cortesia, cuja regra apagaria o período): fica registrado em
   * `billing_events` (`pix-held:<order>`) para estorno ou acerto manual, sem se perder (CodeRabbit PR #49).
   */
  holdPix(orderId: string, now: Date): Promise<void>;
  /** Sub-projeto 26: a última tentativa de pagar a diferença, para não cobrar duas vezes (CodeRabbit PR #50). */
  openUpgrade(): Promise<UpgradeAttempt | null>;
  /** Nova tentativa no Pix, com a order criada. */
  startPixAttempt(orderId: string, now: Date): Promise<void>;
  /** Nova tentativa no cartão, gravada ANTES da cobrança, com a chave de idempotência (CodeRabbit PR #50). */
  startCardAttempt(key: string, now: Date): Promise<void>;
  /**
   * Resultado da cobrança no cartão (fase B), só se a linha ainda é da MESMA chave (compare-and-set): uma resposta
   * atrasada nunca sobrescreve uma tentativa mais nova. Devolve se gravou.
   */
  settleCardAttempt(key: string, status: UpgradeAttempt['status'], paymentId: string | null, now: Date): Promise<boolean>;
  /** O aviso trouxe a recusa do pagamento desta tentativa; `failed`: o Pix foi encerrado sem ninguém poder pagar. */
  markUpgradeRejected(match: AttemptMatch, status?: 'rejected' | 'failed'): Promise<void>;
  /** Sub-projeto 26: esta diferença de upgrade (order ou pagamento) já foi tratada? */
  upgradeHandled(resourceId: string): Promise<boolean>;
  /** Diferença paga que não pode virar Pro agora (não oferecido mais, ou valor menor): registrada para acerto manual. */
  holdUpgrade(resourceId: string, now: Date, key?: string | null): Promise<void>;
  /** U3: Pro na hora, o vencimento não muda, e a troca agendada sai. Uma vez por pagamento. */
  applyUpgrade(resourceId: string, now: Date, key?: string | null): Promise<'applied' | 'duplicate'>;
  /** Pix anual pago (M4): +12 meses a partir do fim do período em vigor (ou de agora), uma vez por order. */
  applyPix(orderId: string, plan: PaidPlan, now: Date): Promise<'applied' | 'duplicate' | 'gone'>;
};

/**
 * Sub-projeto 26: a última tentativa de pagar a diferença do upgrade, em `billing_events` (`upgrade-open:<conta>`, tipo
 * `upgrade_<forma>_<estado>`), sem migration. No Pix, `resource_id` é a order. No cartão, `card:<chave>` antes da
 * cobrança e `card:<chave>:<pagamento>` depois: a chave (a mesma de idempotência e da referência externa do pagamento)
 * identifica a tentativa mesmo quando a resposta do Mercado Pago se perde (CodeRabbit PR #50).
 */
export type UpgradeAttempt = {
  method: 'pix' | 'card';
  /** `rejected`: o cartão foi recusado; `failed`: a cobrança não foi criada por um erro nosso (nada foi cobrado). */
  status: 'pending' | 'rejected' | 'failed' | 'held' | 'applied';
  /** Id estável da tentativa: a chave no cartão, a order no Pix. */
  attemptId: string;
  /** O pagamento (ou a order) no Mercado Pago; nulo na tentativa de cartão ainda sem resposta. */
  paymentId: string | null;
  createdAt: Date;
};

const ATTEMPT_TYPE = /^upgrade_(pix|card)_(pending|rejected|failed|held|applied|open)$/;

/** Lê `card:<chave>[:<pagamento>]`; os formatos anteriores (`key:<chave>`, o pagamento puro) também valem. */
function parseResource(method: UpgradeAttempt['method'], resource: string): { attemptId: string; paymentId: string | null } {
  if (method === 'pix') return { attemptId: resource, paymentId: resource };
  const card = /^card:([^:]+)(?::(.+))?$/.exec(resource);
  if (card) return { attemptId: card[1]!, paymentId: card[2] ?? null };
  if (resource.startsWith('key:')) return { attemptId: resource.slice(4), paymentId: null };
  return { attemptId: resource, paymentId: resource };
}

export async function readUpgradeAttempt(db: DbClient, userId: string): Promise<UpgradeAttempt | null> {
  const row = await db.billingEvent.findUnique({ where: { id: `upgrade-open:${userId}` }, select: { type: true, resourceId: true, receivedAt: true } });
  const match = row ? ATTEMPT_TYPE.exec(row.type) : null;
  if (!row || !match) return null;
  const method = match[1] as UpgradeAttempt['method'];
  // `upgrade_<forma>_open` é o formato do QA do SP26, antes deste: pendente.
  const status = match[2] === 'open' ? 'pending' : (match[2] as UpgradeAttempt['status']);
  return { method, status, ...parseResource(method, row.resourceId), createdAt: row.receivedAt };
}

export type OpenPix = { orderId: string; plan: PaidPlan; createdAt: Date };

/** A tentativa deste pagamento (pela chave, quando o aviso a traz, ou pelo id do pagamento ou da order). */
export type AttemptMatch = { paymentId: string; key?: string | null };

/** Muda o estado da tentativa só se ela ainda é a deste pagamento; uma mais nova não é tocada. */
async function setAttemptStatus(db: DbClient, userId: string, match: AttemptMatch, status: UpgradeAttempt['status']): Promise<void> {
  const attempt = await readUpgradeAttempt(db, userId);
  if (!attempt) return;
  const mine = (match.key && attempt.attemptId === match.key) || attempt.paymentId === match.paymentId;
  if (!mine) return;
  const resourceId = attempt.method === 'card' ? `card:${attempt.attemptId}:${match.paymentId}` : attempt.attemptId;
  await db.billingEvent.update({ where: { id: `upgrade-open:${userId}` }, data: { type: `upgrade_${attempt.method}_${status}`, resourceId } });
}

/**
 * Uma cobrança por vez, até o fim da transação: aplicar (`activateCharge`) e guardar para o estorno (`holdCharge`) nunca
 * se cruzam. Sempre depois da trava da conta, quando as duas são pedidas; `holdCharge` só pede esta.
 */
async function lockCharge(tx: DbClient, chargeId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('charge'), hashtext(${chargeId}))`;
}

/** Na varredura das vivas: com referência de conta (`known`) ou sem (`unreferenced`). */
export type SweepGroup = 'known' | 'unreferenced';
/** Bem mais que o `billing:open-pix` leva: a trava dele não pode vencer no meio. */
const OPEN_PIX_LOCK_MS = 60 * 60_000;

const CANCELED_NOTE = 'preapproval_canceled';
/** Conferida como cancelada no Mercado Pago ao excluir a conta (`preapproval-closed:<id>`): de lá ela não volta. */
const CLOSED_NOTE = 'preapproval_closed';
async function writeCanceledNote(db: DbClient, userId: string, preapprovalId: string, now: Date): Promise<void> {
  const data = { type: CANCELED_NOTE, resourceId: `${userId}:${preapprovalId}`, receivedAt: now, processedAt: now };
  await db.billingEvent.upsert({ where: { id: `preapproval-canceled:${preapprovalId}` }, create: { id: `preapproval-canceled:${preapprovalId}`, ...data }, update: data });
}

/**
 * Escritas da cobrança (sub-projeto 25). Toda mudança de estado pega a trava do perfil (a mesma da criação, da
 * exclusão e da rotina diária) e confere que a conta não foi apagada no meio.
 */
export function createBillingRepository(db: Db) {
  /** Uma escrita sob a trava do perfil; `gone` se a conta já foi apagada. */
  function locked<T>(userId: string, fn: (tx: DbClient) => Promise<T>, gone: T): Promise<T> {
    return db.$transaction(async (tx) => {
      await lockProfile(tx, userId);
      if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return gone;
      return fn(tx);
    });
  }

  return {
    find(userId: string): Promise<SubscriptionState | null> {
      return db.subscription.findUnique({ where: { userId }, select: SELECT });
    },
    /**
     * Ações da pessoa (assinar, trocar, cancelar, cartão, Pix; Review Focus 4 e CodeRabbit PR #49): a conta fica
     * travada da leitura até a gravação, incluindo a chamada ao Mercado Pago (até 10 s, o limite do cliente). Duas
     * ações ao mesmo tempo viram uma fila: a segunda espera e lê o estado novo, e o Mercado Pago e a conta mudam na
     * mesma ordem. Se algo lançar, a transação desfaz o que foi gravado (inclusive a reserva do teste). Nulo = a conta
     * já foi apagada (ou está sendo).
     */
    withAccount<T>(userId: string, fn: (ops: AccountOps) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T | null> {
      return db.$transaction(
        async (tx) => {
          await lockProfile(tx, userId);
          if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return null;
          const canceled = async (providerRef: string, now: Date) =>
            (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null, pendingFrom: null } })).count === 1;
          return fn({
            read: () => tx.subscription.findUnique({ where: { userId }, select: SELECT }),
            linkOf: async (providerRef) => {
              const owners = await tx.subscription.findMany({ where: { providerRef }, select: { userId: true } });
              if (owners.some((o) => o.userId !== userId)) return 'other';
              return owners.length > 0 ? 'mine' : 'none';
            },
            // P9: `skipDuplicates` + `count`, como na criação da conta.
            claimTrial: async (emailHash, now) => (await tx.trialHistory.createMany({ data: [{ emailHash, usedAt: now }], skipDuplicates: true })).count === 1,
            saveCard: async (data) => {
              await tx.subscription.update({
                where: { userId },
                data: {
                  ...(data.trialEndsAt ? { status: 'trial', trialEndsAt: data.trialEndsAt } : {}),
                  plan: data.plan, billingCycle: data.cycle, pendingPlan: null, pendingCycle: null, pendingFrom: null,
                  provider: 'mercadopago', providerRef: data.providerRef, paymentMethod: 'card', cardLast4: data.cardLast4, canceledAt: null,
                },
              });
            },
            applyChange: async (providerRef, data) =>
              (
                await tx.subscription.updateMany({
                  where: { userId, providerRef, canceledAt: null },
                  data: { plan: data.plan, billingCycle: data.cycle, pendingPlan: data.pendingPlan, pendingCycle: data.pendingCycle, pendingFrom: null },
                })
              ).count === 1,
            markCanceled: canceled,
            setCard: async (providerRef, cardLast4) => (await tx.subscription.updateMany({ where: { userId, providerRef }, data: { cardLast4 } })).count === 1,
            activateCharge: async (providerRef, chargeId, data, now) => {
              const sub = await tx.subscription.findFirst({
                where: { userId, providerRef },
                select: { currentPeriodEnd: true, plan: true, billingCycle: true, pendingPlan: true, pendingCycle: true },
              });
              if (!sub) return 'other';
              await lockCharge(tx, chargeId);
              const released = (await tx.billingEvent.deleteMany({ where: { id: `charge-held:${chargeId}` } })).count > 0;
              const first = await tx.billingEvent.createMany({
                data: [{ id: `charge-applied:${chargeId}`, type: 'charge_applied', resourceId: chargeId, receivedAt: now, processedAt: now }],
                skipDuplicates: true,
              });
              if (first.count === 0) return released ? 'released' : 'duplicate';
              const expected = { plan: sub.pendingPlan ?? sub.plan, cycle: sub.pendingCycle ?? sub.billingCycle };
              const matches = expected.plan === data.charged.plan && expected.cycle === data.charged.cycle;
              const end = sub.currentPeriodEnd && sub.currentPeriodEnd > data.periodEnd ? sub.currentPeriodEnd : data.periodEnd;
              await tx.subscription.update({
                where: { userId },
                data: {
                  status: 'active', currentPeriodEnd: end, trialEndsAt: null, expiredAt: null, paymentMethod: 'card',
                  ...(matches || sub.plan === null
                    ? { plan: data.charged.plan, billingCycle: data.charged.cycle, pendingPlan: null, pendingCycle: null, pendingFrom: null }
                    : {}),
                },
              });
              return released ? 'released' : 'applied';
            },
            noteCanceled: (preapprovalId, now) => writeCanceledNote(tx, userId, preapprovalId, now),
            openUpgrade: () => readUpgradeAttempt(tx, userId),
            startPixAttempt: async (orderId, now) => {
              const data = { type: 'upgrade_pix_pending', resourceId: orderId, receivedAt: now, processedAt: null };
              await tx.billingEvent.upsert({ where: { id: `upgrade-open:${userId}` }, create: { id: `upgrade-open:${userId}`, ...data }, update: data });
            },
            startCardAttempt: async (key, now) => {
              const data = { type: 'upgrade_card_pending', resourceId: `card:${key}`, receivedAt: now, processedAt: null };
              await tx.billingEvent.upsert({ where: { id: `upgrade-open:${userId}` }, create: { id: `upgrade-open:${userId}`, ...data }, update: data });
            },
            settleCardAttempt: async (key, status, paymentId, now) => {
              const attempt = await readUpgradeAttempt(tx, userId);
              if (!attempt || attempt.method !== 'card' || attempt.attemptId !== key) return false;
              // O estado só avança: retida ou aplicada (pelo aviso, no meio) nunca volta a pendente nem vira recusada
              // (CodeRabbit PR #50).
              if (attempt.status === 'held' || attempt.status === 'applied') return false;
              await tx.billingEvent.update({
                where: { id: `upgrade-open:${userId}` },
                data: { type: `upgrade_card_${status}`, resourceId: paymentId ? `card:${key}:${paymentId}` : `card:${key}`, receivedAt: now },
              });
              return true;
            },
            markUpgradeRejected: (match, status = 'rejected') => setAttemptStatus(tx, userId, match, status),
            upgradeHandled: async (resourceId) =>
              (await tx.billingEvent.count({ where: { id: { in: [`upgrade-applied:${resourceId}`, `upgrade-held:${resourceId}`] } } })) > 0,
            holdUpgrade: async (resourceId, now, key) => {
              await tx.billingEvent.createMany({
                data: [{ id: `upgrade-held:${resourceId}`, type: 'upgrade_held', resourceId, receivedAt: now, processedAt: now }],
                skipDuplicates: true,
              });
              await setAttemptStatus(tx, userId, { paymentId: resourceId, key }, 'held');
            },
            applyUpgrade: async (resourceId, now, key) => {
              const first = await tx.billingEvent.createMany({
                data: [{ id: `upgrade-applied:${resourceId}`, type: 'upgrade_applied', resourceId, receivedAt: now, processedAt: now }],
                skipDuplicates: true,
              });
              if (first.count === 0) return 'duplicate';
              await tx.subscription.update({
                where: { userId },
                data: { plan: 'pro', billingCycle: 'yearly', pendingPlan: null, pendingCycle: null, pendingFrom: null },
              });
              await setAttemptStatus(tx, userId, { paymentId: resourceId, key }, 'applied');
              return 'applied';
            },
            pixState: async (orderId) => {
              const rows = await tx.billingEvent.findMany({ where: { id: { in: [`pix-applied:${orderId}`, `pix-held:${orderId}`] } }, select: { id: true } });
              if (rows.length === 0) return null;
              return rows.some((r) => r.id.startsWith('pix-applied:')) ? 'applied' : 'held';
            },
            openPix: async () => {
              const open = await tx.billingEvent.findUnique({ where: { id: `pix-open:${userId}` }, select: { type: true, resourceId: true, receivedAt: true } });
              return open && { orderId: open.resourceId, plan: open.type === 'pix_open_pro' ? 'pro' : 'essential', createdAt: open.receivedAt };
            },
            startPix: async (orderId, plan, now) => {
              const data = { type: `pix_open_${plan}`, resourceId: orderId, receivedAt: now, processedAt: null };
              await tx.billingEvent.upsert({ where: { id: `pix-open:${userId}` }, create: { id: `pix-open:${userId}`, ...data }, update: data });
            },
            holdPix: async (orderId, now) => {
              await tx.billingEvent.createMany({
                data: [{ id: `pix-held:${orderId}`, type: 'pix_held', resourceId: orderId, receivedAt: now, processedAt: now }],
                skipDuplicates: true,
              });
            },
            applyPix: async (orderId, plan, now) => {
              const sub = await tx.subscription.findUnique({
                where: { userId },
                select: { status: true, plan: true, currentPeriodEnd: true, pendingPlan: true, pendingFrom: true },
              });
              if (!sub) return 'gone';
              const first = await tx.billingEvent.createMany({
                data: [{ id: `pix-applied:${orderId}`, type: 'pix_applied', resourceId: orderId, receivedAt: now, processedAt: now }],
                skipDuplicates: true,
              });
              if (first.count === 0) return 'duplicate';
              const early = sub.status === 'active' && !!sub.currentPeriodEnd && sub.currentPeriodEnd > now;
              const base = early && sub.currentPeriodEnd ? sub.currentPeriodEnd : now;
              // Renovação antecipada para outro plano: o plano pago segue até o fim do período em vigor e a troca entra
              // depois, pela rotina diária (`applyPixRenewals`); o mesmo plano só soma o ano (CodeRabbit PR #49).
              // Antes de comparar, a troca que já venceu (passou do `pending_from` e a rotina ainda não acertou a linha)
              // vira o plano de agora, e a data dela é consumida: senão um Pix pago nessa janela apagaria o plano já pago
              // (CodeRabbit PR #49, 3ª rodada).
              const due = !!sub.pendingPlan && !!sub.pendingFrom && sub.pendingFrom <= now;
              const current = due ? { plan: sub.pendingPlan, pendingFrom: null } : { plan: sub.plan, pendingFrom: sub.pendingFrom };
              const scheduled = early && current.plan !== null && current.plan !== plan;
              await tx.subscription.update({
                where: { userId },
                data: {
                  status: 'active', plan: scheduled ? current.plan : plan, billingCycle: 'yearly', currentPeriodEnd: addMonthsUtc(base, 12),
                  trialEndsAt: null, expiredAt: null, provider: 'mercadopago', providerRef: orderId, paymentMethod: 'pix', cardLast4: null,
                  canceledAt: null, pendingPlan: scheduled ? plan : null, pendingCycle: null,
                  // Dois Pix antecipados seguidos: a troca continua no fim do período que estava pago antes do primeiro.
                  pendingFrom: scheduled ? (current.pendingFrom ?? sub.currentPeriodEnd) : null,
                },
              });
              return 'applied';
            },
          });
        },
        { maxWait: 10_000, timeout: opts.timeoutMs ?? 30_000 },
      );
    },
    /** M9: registra o aviso. Falso se ele já foi processado; um que falhou antes é processado de novo. */
    async beginEvent(id: string, type: string, resourceId: string, now: Date): Promise<boolean> {
      await db.billingEvent.createMany({ data: [{ id, type, resourceId, receivedAt: now }], skipDuplicates: true });
      const event = await db.billingEvent.findUnique({ where: { id }, select: { processedAt: true } });
      return event?.processedAt === null;
    },
    /** Esta assinatura do Mercado Pago é a de alguma conta? Fora da trava; dentro dela, `linkOf`. */
    async isLinked(providerRef: string): Promise<boolean> {
      return (await db.subscription.count({ where: { providerRef } })) > 0;
    },
    /**
     * Cobrança aprovada de uma assinatura que não é a da conta: fica em `billing_events` (`charge-held:<cobrança>`, com
     * `<conta>:<assinatura>`) para o estorno manual, como `pix-held` e `upgrade-held`. Fora da transação, para ficar
     * gravada mesmo se o cancelamento falhar. A que já deu acesso (`charge-applied`) não entra: o aviso dela pode se
     * repetir depois de a pessoa trocar de assinatura, pagar no Pix ou excluir a conta, e o pagamento é válido. Com a
     * trava da cobrança: uma aplicação em andamento termina antes. `already-held`: já estava na lista.
     */
    async holdCharge(chargeId: string, userId: string, preapprovalId: string, now: Date): Promise<'held' | 'already-held' | 'applied'> {
      return db.$transaction(
        async (tx) => {
          await lockCharge(tx, chargeId);
          if ((await tx.billingEvent.count({ where: { id: `charge-applied:${chargeId}` } })) > 0) return 'applied';
          const first = await tx.billingEvent.createMany({
            data: [{ id: `charge-held:${chargeId}`, type: 'charge_held', resourceId: `${userId}:${preapprovalId}`, receivedAt: now, processedAt: now }],
            skipDuplicates: true,
          });
          return first.count === 1 ? 'held' : 'already-held';
        },
        { maxWait: 10_000 },
      );
    },
    /**
     * Anota, ANTES de cancelar no Mercado Pago, a assinatura que vai deixar de ser cobrada (`preapproval-canceled:<id>`,
     * com `<conta>:<assinatura>`). Num commit próprio, em outra conexão: a anotação fica mesmo se a API cair ou se a
     * transação de quem cancela for desfeita, e a rotina diária registra as cobranças que faltarem.
     */
    async noteCanceled(userId: string, preapprovalId: string, now: Date): Promise<void> {
      await writeCanceledNote(db, userId, preapprovalId, now);
    },
    /**
     * Grava, ANTES de pedir a assinatura ao Mercado Pago, que esta conta tentou assinar (`subscribe-attempt:<conta>`, a
     * última tentativa): se a resposta se perder, a exclusão da conta sabe que precisa procurar lá.
     */
    async noteAttempt(userId: string, now: Date): Promise<void> {
      const data = { type: 'subscribe_attempt', resourceId: userId, receivedAt: now, processedAt: now };
      await db.billingEvent.upsert({ where: { id: `subscribe-attempt:${userId}` }, create: { id: `subscribe-attempt:${userId}`, ...data }, update: data });
    },
    /** Esta conta já tentou assinar? (`noteAttempt`) */
    async hasAttempt(userId: string): Promise<boolean> {
      return (await db.billingEvent.count({ where: { id: `subscribe-attempt:${userId}` } })) > 0;
    },
    /**
     * O login já saiu, depois de todas as assinaturas serem canceladas (`login-deleted:<conta>`): só faltam os dados. É
     * definitivo: sem o login, a exclusão não volta atrás e ninguém assina de novo com esta conta.
     */
    async noteLoginDeleted(userId: string, now: Date): Promise<void> {
      await db.billingEvent.createMany({
        data: [{ id: `login-deleted:${userId}`, type: 'login_deleted', resourceId: userId, receivedAt: now, processedAt: now }],
        skipDuplicates: true,
      });
    },
    async isLoginDeleted(userId: string): Promise<boolean> {
      return (await db.billingEvent.count({ where: { id: `login-deleted:${userId}` } })) > 0;
    },
    /** Algum rastro de cobrança em `billing_events`: tentativa de assinar, Pix, upgrade, assinatura cancelada por nós ou cobrança para estorno. */
    async hasTrace(userId: string): Promise<boolean> {
      const ids = ['subscribe-attempt', 'pix-open', 'upgrade-open'].map((kind) => `${kind}:${userId}`);
      return (await db.billingEvent.count({ where: { OR: [{ id: { in: ids } }, { resourceId: { startsWith: `${userId}:` } }] } })) > 0;
    },
    /** As já anotadas desta conta, de qualquer data, menos as que uma tentativa de exclusão já conferiu como canceladas (`noteClosed`). */
    async notedOf(userId: string): Promise<string[]> {
      const rows = await db.billingEvent.findMany({
        where: { type: { in: [CANCELED_NOTE, CLOSED_NOTE] }, resourceId: { startsWith: `${userId}:` } }, select: { type: true, resourceId: true },
      });
      const closed = new Set(rows.filter((r) => r.type === CLOSED_NOTE).map((r) => r.resourceId));
      return rows.filter((r) => !closed.has(r.resourceId)).map(({ resourceId }) => resourceId.slice(userId.length + 1));
    },
    /** Só depois de o Mercado Pago confirmar o cancelamento: a próxima tentativa de excluir a conta não a lê de novo. */
    async noteClosed(userId: string, preapprovalId: string, now: Date): Promise<void> {
      await db.billingEvent.createMany({
        data: [{ id: `preapproval-closed:${preapprovalId}`, type: CLOSED_NOTE, resourceId: `${userId}:${preapprovalId}`, receivedAt: now, processedAt: now }],
        skipDuplicates: true,
      });
    },
    /** As anotadas desde `since`, começando pela que espera a releitura há mais tempo (`noteReread`). */
    async canceledSince(since: Date): Promise<{ userId: string; preapprovalId: string }[]> {
      const rows = await db.billingEvent.findMany({ where: { type: CANCELED_NOTE, receivedAt: { gte: since } }, select: { resourceId: true }, orderBy: [{ processedAt: { sort: 'asc', nulls: 'first' } }, { receivedAt: 'asc' }] });
      return rows.map(({ resourceId }) => {
        const at = resourceId.indexOf(':');
        return { userId: resourceId.slice(0, at), preapprovalId: resourceId.slice(at + 1) };
      });
    },
    /** A releitura das cobranças desta já teve a vez, dando certo ou não: vai para o fim da fila. O prazo (`received_at`) não muda. */
    async noteReread(preapprovalId: string, now: Date): Promise<void> {
      await db.billingEvent.updateMany({ where: { id: `preapproval-canceled:${preapprovalId}` }, data: { processedAt: now } });
    },
    /** Onde a última varredura das assinaturas vivas parou por falta de tempo (`sweep-cursor:<grupo>`): a primeira não vista. */
    async sweepCursor(group: SweepGroup): Promise<string | null> {
      return (await db.billingEvent.findUnique({ where: { id: `sweep-cursor:${group}` }, select: { resourceId: true } }))?.resourceId ?? null;
    },
    /** Nulo = viu todas: a próxima começa do início. */
    async saveSweepCursor(group: SweepGroup, preapprovalId: string | null, now: Date): Promise<void> {
      const id = `sweep-cursor:${group}`;
      if (preapprovalId === null) {
        await db.billingEvent.deleteMany({ where: { id } });
        return;
      }
      const data = { type: 'sweep_cursor', resourceId: preapprovalId, receivedAt: now, processedAt: now };
      await db.billingEvent.upsert({ where: { id }, create: { id, ...data }, update: data });
    },
    /** Com `withAccount` nulo, separa a exclusão provisória (os dados ainda existem, e ela pode voltar atrás) da terminada. */
    async hasProfile(userId: string): Promise<boolean> {
      return (await db.profile.count({ where: { id: userId } })) > 0;
    },
    /**
     * Um `billing:open-pix` por vez; nulo = outro está rodando. A trava é da transação, não da sessão, porque o pooler
     * troca de conexão entre as transações, e sai sozinha se o comando cair. O trabalho usa outras conexões: se esta se
     * perder no fim, o resultado já pronto vale.
     */
    async withOpenPixLock<T>(fn: () => Promise<T>): Promise<{ value: T } | null> {
      let done: { value: T } | null = null;
      try {
        return await db.$transaction(
          async (tx) => {
            const [row] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('open-pix'), 0) AS "ok"`;
            if (!row?.ok) return null;
            done = { value: await fn() };
            return done;
          },
          { maxWait: 10_000, timeout: OPEN_PIX_LOCK_MS },
        );
      } catch (err) {
        if (done) return done;
        throw err;
      }
    },
    async finishEvent(id: string, now: Date): Promise<void> {
      await db.billingEvent.update({ where: { id }, data: { processedAt: now } });
    },
    /**
     * Cancelamento já feito no Mercado Pago antes de apagar a conta: fica mesmo se a exclusão parar (CodeRabbit PR #49).
     * Só a assinatura que ainda é a da conta: se outra tomou o lugar no meio, nada muda.
     */
    async recordCanceled(userId: string, providerRef: string, now: Date): Promise<void> {
      await db.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null, pendingFrom: null } });
    },
    async markCanceledByProvider(userId: string, providerRef: string, now: Date): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null, pendingFrom: null } })).count === 1,
        false,
      );
    },
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
