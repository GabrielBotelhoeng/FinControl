import type { BillingCycle, EffectivePlan, PaidPlan, SubscriptionStatus } from '@fincontrol/shared';

/** Sub-projeto 24 (P3 e P4). */
export const TRIAL_DAYS = 7;
export const GRACE_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionState = {
  status: SubscriptionStatus;
  plan: PaidPlan | null;
  billingCycle?: BillingCycle | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  expiredAt: Date | null;
};

/** Até quando a conta tem acesso (ou desde quando não tem, no `expired`). Nulo = sem fim. */
export function accessEndsAt(sub: SubscriptionState): Date | null {
  switch (sub.status) {
    case 'trial':
      return sub.trialEndsAt;
    case 'active':
      return sub.currentPeriodEnd;
    case 'expired':
      return sub.expiredAt;
    case 'courtesy':
      return null;
  }
}

/**
 * O plano que vale agora. O fim do teste e do período é conferido na hora, sem esperar a rotina diária gravar o
 * `expired`. `sub` nulo é a demo (P10). Com a chave desligada (P11), todo mundo é Pro.
 */
export function effectivePlan(sub: SubscriptionState | null, now: Date, enforced: boolean): EffectivePlan {
  if (!enforced || sub === null || sub.status === 'courtesy') return 'pro';
  if (sub.status === 'expired') return 'blocked';
  const end = accessEndsAt(sub);
  if (end !== null && now.getTime() >= end.getTime()) return 'blocked';
  return sub.status === 'trial' ? 'pro' : (sub.plan ?? 'essential');
}

/** Quando a conta bloqueada será apagada (P4): fim do acesso + 30 dias. Nulo se ela não está bloqueada. */
export function deleteAtOf(sub: SubscriptionState | null, now: Date, enforced: boolean): Date | null {
  if (sub === null || effectivePlan(sub, now, enforced) !== 'blocked') return null;
  const end = accessEndsAt(sub) ?? now;
  return new Date(end.getTime() + GRACE_DAYS * DAY_MS);
}

/** Dias que faltam, arredondados para cima ("faltam 7 dias" no primeiro dia do teste). */
export const daysLeft = (until: Date, now: Date): number => Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY_MS));

export const trialEndFrom = (now: Date): Date => new Date(now.getTime() + TRIAL_DAYS * DAY_MS);
