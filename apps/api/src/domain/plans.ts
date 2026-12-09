import { yearlyUpgradeQuote, type BillingCycle, type EffectivePlan, type PaidPlan, type PaymentMethod, type SubscriptionStatus } from '@fincontrol/shared';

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
  /** Sub-projeto 25: a conta `incomplete` conta os 30 dias a partir daqui. */
  createdAt?: Date;
  providerRef?: string | null;
  paymentMethod?: PaymentMethod | null;
  cardLast4?: string | null;
  pendingPlan?: PaidPlan | null;
  pendingCycle?: BillingCycle | null;
  /** Troca agendada no Pix: vale a partir daqui (CodeRabbit PR #49). */
  pendingFrom?: Date | null;
  canceledAt?: Date | null;
};

/**
 * O plano pago e a troca agendada como valem agora: a troca do Pix com data passou a valer assim que a data chega,
 * sem esperar a rotina diária, que só acerta a linha depois (CodeRabbit PR #49).
 */
export function planNow(sub: SubscriptionState, now: Date): { plan: PaidPlan | null; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null } {
  if (sub.pendingPlan && sub.pendingFrom && now.getTime() >= sub.pendingFrom.getTime()) return { plan: sub.pendingPlan, pendingPlan: null, pendingCycle: null };
  return { plan: sub.plan, pendingPlan: sub.pendingPlan ?? null, pendingCycle: sub.pendingCycle ?? null };
}

/**
 * Tolerância de cobrança (sub-projeto 25, decisão do usuário): o Mercado Pago cobra "no dia" e o aviso chega depois, e
 * tenta de novo quando a cobrança é recusada (M6). A assinatura do cartão em vigor só bloqueia 3 dias depois do fim.
 */
export const BILLING_GRACE_DAYS = 3;

/** Assinatura do cartão em vigor: `trial`/`active`, com a assinatura do Mercado Pago e não cancelada. */
export const cardGraceApplies = (sub: SubscriptionState): boolean =>
  (sub.status === 'trial' || sub.status === 'active') && sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt;

/**
 * Até quando a conta tem acesso (ou desde quando não tem, no `expired`/`incomplete`). Nulo = sem fim. Com a
 * tolerância de cobrança, o fim do teste ou do período vale 3 dias depois; a carência de 30 dias conta daí.
 */
export function accessEndsAt(sub: SubscriptionState): Date | null {
  const grace = (end: Date | null) => (end && cardGraceApplies(sub) ? new Date(end.getTime() + BILLING_GRACE_DAYS * DAY_MS) : end);
  switch (sub.status) {
    case 'incomplete':
      return sub.createdAt ?? null;
    case 'trial':
      return grace(sub.trialEndsAt);
    case 'active':
      return grace(sub.currentPeriodEnd);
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
  if (sub.status === 'expired' || sub.status === 'incomplete') return 'blocked';
  const end = accessEndsAt(sub);
  if (end !== null && now.getTime() >= end.getTime()) return 'blocked';
  return sub.status === 'trial' ? 'pro' : (planNow(sub, now).plan ?? 'essential');
}

/**
 * Sub-projeto 26 (U1, U5-U7): o upgrade Essencial anual -> Pro anual pagando só a diferença é oferecido a quem está
 * `active` no Essencial anual (no plano de agora, `planNow`), no cartão em vigor ou no Pix, com pelo menos 1 dia até o
 * vencimento. Devolve a cotação, ou nulo (trial, mensal, Pro, cortesia, menos de 1 dia, cartão cancelado).
 */
export function yearlyUpgradeOffer(sub: SubscriptionState | null, now: Date): { amountCents: number; daysLeft: number; periodEnd: Date } | null {
  if (!sub || sub.status !== 'active' || sub.billingCycle !== 'yearly' || !sub.currentPeriodEnd) return null;
  const current = planNow(sub, now);
  if (current.plan !== 'essential') return null;
  // O Pro já agendado (troca para a renovação, ou um Pix antecipado do Pro que estendeu o período): nada a cobrar agora
  // (CodeRabbit PR #50).
  if (current.pendingPlan === 'pro') return null;
  const card = sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt;
  if (!card && sub.paymentMethod !== 'pix') return null;
  const quote = yearlyUpgradeQuote(sub.currentPeriodEnd, now);
  return quote ? { amountCents: quote.amountCents, daysLeft: quote.daysLeft, periodEnd: sub.currentPeriodEnd } : null;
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

/** Sub-projeto 25 (M4): a faixa do Pix anual aparece a 7 dias do fim. */
export const PIX_RENEWAL_NOTICE_DAYS = 7;

/** Soma meses no calendário (UTC), parando no último dia do mês: 31/01 + 1 mês = 28/02. */
export function addMonthsUtc(d: Date, months: number): Date {
  const r = new Date(d.getTime());
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + months);
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}
