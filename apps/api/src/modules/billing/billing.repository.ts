import type { BillingCycle, PaidPlan } from '@fincontrol/shared';
import { addMonthsUtc, type SubscriptionState } from '../../domain/plans';
import type { Db, DbClient } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';

const SELECT = {
  status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true, createdAt: true,
  providerRef: true, paymentMethod: true, cardLast4: true, pendingPlan: true, pendingCycle: true, canceledAt: true,
} as const;

/** O que o `subscribe` faz dentro da trava. */
export type SubscribeOps = {
  read(): Promise<SubscriptionState | null>;
  /** Reserva o teste do e-mail. Falso se o e-mail já testou. */
  claimTrial(emailHash: string, now: Date): Promise<boolean>;
  /** Com `trialEndsAt`, vira `trial`; sem, fica como está até o aviso da primeira cobrança. */
  saveCard(data: { trialEndsAt: Date | null; plan: PaidPlan; cycle: BillingCycle; providerRef: string; cardLast4: string | null }): Promise<void>;
};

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
     * Assinar (Review Focus 4): a conta fica travada durante a chamada ao Mercado Pago (até 10 s, o limite do cliente).
     * Dois "Assinar" ao mesmo tempo viram um: o segundo espera e lê o estado novo. Se algo lançar (cartão recusado,
     * Mercado Pago fora do ar), a transação desfaz a reserva do teste sozinha. Nulo = a conta já foi apagada.
     */
    subscribeLocked<T>(userId: string, fn: (ops: SubscribeOps) => Promise<T>): Promise<T | null> {
      return db.$transaction(
        async (tx) => {
          await lockProfile(tx, userId);
          if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return null;
          return fn({
            read: () => tx.subscription.findUnique({ where: { userId }, select: SELECT }),
            // P9: `skipDuplicates` + `count`, como na criação da conta.
            claimTrial: async (emailHash, now) => (await tx.trialHistory.createMany({ data: [{ emailHash, usedAt: now }], skipDuplicates: true })).count === 1,
            saveCard: async (data) => {
              await tx.subscription.update({
                where: { userId },
                data: {
                  ...(data.trialEndsAt ? { status: 'trial', trialEndsAt: data.trialEndsAt } : {}),
                  plan: data.plan, billingCycle: data.cycle, pendingPlan: null, pendingCycle: null,
                  provider: 'mercadopago', providerRef: data.providerRef, paymentMethod: 'card', cardLast4: data.cardLast4, canceledAt: null,
                },
              });
            },
          });
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    },
    /** M7: plano e ciclo de agora e o que entra na renovação. Só na assinatura do cartão que ainda é a da conta. */
    async applyChange(
      userId: string,
      providerRef: string,
      data: { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null },
    ): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (
            await tx.subscription.updateMany({
              where: { userId, providerRef, canceledAt: null },
              data: { plan: data.plan, billingCycle: data.cycle, pendingPlan: data.pendingPlan, pendingCycle: data.pendingCycle },
            })
          ).count === 1,
        false,
      );
    },
    /** M6 e M8: cancelada; o acesso segue até o fim do período (a rotina diária expira depois). */
    async markCanceled(userId: string, providerRef: string, now: Date): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null } })).count === 1,
        false,
      );
    },
    async setCard(userId: string, providerRef: string, cardLast4: string | null): Promise<boolean> {
      return locked(userId, async (tx) => (await tx.subscription.updateMany({ where: { userId, providerRef }, data: { cardLast4 } })).count === 1, false);
    },
    /** M9: registra o aviso. Falso se ele já foi processado; um que falhou antes é processado de novo. */
    async beginEvent(id: string, type: string, resourceId: string, now: Date): Promise<boolean> {
      await db.billingEvent.createMany({ data: [{ id, type, resourceId, receivedAt: now }], skipDuplicates: true });
      const event = await db.billingEvent.findUnique({ where: { id }, select: { processedAt: true } });
      return event?.processedAt === null;
    },
    async finishEvent(id: string, now: Date): Promise<void> {
      await db.billingEvent.update({ where: { id }, data: { processedAt: now } });
    },
    /**
     * Cobrança do cartão aprovada: `active` com o plano e o ciclo da assinatura no Mercado Pago (o que estava agendado
     * entra aqui) e o período até a próxima cobrança, nunca para trás. Só a assinatura que é a da conta. Cada cobrança
     * vale uma vez (`charge-applied:<id>`, na mesma transação): um reenvio dela, depois de uma troca agendada, não relê
     * o preço atual nem aplica a troca sem renovação (CodeRabbit PR #49).
     */
    async activateFromCharge(
      userId: string,
      providerRef: string,
      chargeId: string,
      data: { plan: PaidPlan; cycle: BillingCycle; periodEnd: Date },
      now: Date,
    ): Promise<'applied' | 'duplicate' | 'other'> {
      return locked<'applied' | 'duplicate' | 'other'>(
        userId,
        async (tx) => {
          const sub = await tx.subscription.findFirst({ where: { userId, providerRef }, select: { currentPeriodEnd: true } });
          if (!sub) return 'other';
          const first = await tx.billingEvent.createMany({
            data: [{ id: `charge-applied:${chargeId}`, type: 'charge_applied', resourceId: chargeId, receivedAt: now, processedAt: now }],
            skipDuplicates: true,
          });
          if (first.count === 0) return 'duplicate';
          const end = sub.currentPeriodEnd && sub.currentPeriodEnd > data.periodEnd ? sub.currentPeriodEnd : data.periodEnd;
          await tx.subscription.update({
            where: { userId },
            data: {
              status: 'active', plan: data.plan, billingCycle: data.cycle, pendingPlan: null, pendingCycle: null,
              currentPeriodEnd: end, trialEndsAt: null, expiredAt: null, paymentMethod: 'card',
            },
          });
          return 'applied';
        },
        'other',
      );
    },
    async markCanceledByProvider(userId: string, providerRef: string, now: Date): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null } })).count === 1,
        false,
      );
    },
    /** Pix anual pago (M4): +12 meses a partir do fim do período em vigor (ou de agora), uma vez por order. */
    async applyPix(userId: string, orderId: string, plan: PaidPlan, now: Date): Promise<'applied' | 'duplicate' | 'gone'> {
      return locked<'applied' | 'duplicate' | 'gone'>(
        userId,
        async (tx) => {
          const sub = await tx.subscription.findUnique({ where: { userId }, select: { status: true, currentPeriodEnd: true } });
          if (!sub) return 'gone';
          const first = await tx.billingEvent.createMany({
            data: [{ id: `pix-applied:${orderId}`, type: 'pix_applied', resourceId: orderId, receivedAt: now, processedAt: now }],
            skipDuplicates: true,
          });
          if (first.count === 0) return 'duplicate';
          const base = sub.status === 'active' && sub.currentPeriodEnd && sub.currentPeriodEnd > now ? sub.currentPeriodEnd : now;
          await tx.subscription.update({
            where: { userId },
            data: {
              status: 'active', plan, billingCycle: 'yearly', currentPeriodEnd: addMonthsUtc(base, 12), trialEndsAt: null, expiredAt: null,
              provider: 'mercadopago', providerRef: orderId, paymentMethod: 'pix', cardLast4: null, canceledAt: null, pendingPlan: null, pendingCycle: null,
            },
          });
          return 'applied';
        },
        'gone',
      );
    },
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
