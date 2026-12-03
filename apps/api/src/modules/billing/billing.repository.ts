import type { BillingCycle, PaidPlan } from '@fincontrol/shared';
import type { SubscriptionState } from '../../domain/plans';
import type { Db } from '../../infra/prisma';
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
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
