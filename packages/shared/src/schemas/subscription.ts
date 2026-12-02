/** Sub-projeto 24: assinatura e plano efetivo. */
export type SubscriptionStatus = 'trial' | 'active' | 'expired' | 'courtesy';
export type PaidPlan = 'essential' | 'pro';
/** O que a conta usa agora: o plano, ou `blocked` (sem plano, P4). */
export type EffectivePlan = PaidPlan | 'blocked';
export type BillingCycle = 'monthly' | 'yearly';

/** Prévia do upgrade (P7): só contagens, nunca o conteúdo. */
export type ProDataCountsDTO = { assets: number; debts: number; loans: number; transactions: number };

export type SubscriptionDTO = {
  status: SubscriptionStatus;
  plan: EffectivePlan;
  billingCycle: BillingCycle | null;
  /** Fim do teste (ISO). Nulo fora do `trial` ou no teste que ainda começa no lançamento (P12). */
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  /** Quando a conta bloqueada será apagada (ISO), bloqueio + 30 dias. Nulo se não está bloqueada. */
  deleteAt: string | null;
  daysUntilDelete: number | null;
  /** `BILLING_ENFORCED` (P11). Desligada, nada é bloqueado e a web não mostra faixa nem cadeado. */
  enforced: boolean;
  /** Só no Essencial: o que está guardado atrás do cadeado (P6, P7). */
  proData: ProDataCountsDTO | null;
};

/** `code` dos 402 da API. */
export const PLAN_REQUIRED = 'plan_required';
export const SUBSCRIPTION_EXPIRED = 'subscription_expired';
