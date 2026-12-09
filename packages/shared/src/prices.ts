/**
 * Preços dos planos, sem zod: o site (pedaço de entrada) importa daqui por `@fincontrol/shared/prices` (sub-projeto 18,
 * E10; sub-projeto 26). O barrel reexporta tudo, então quem importa de `@fincontrol/shared` não muda.
 */
export type PaidPlan = 'essential' | 'pro';
export type BillingCycle = 'monthly' | 'yearly';

/** P1: preços em centavos. Fonte única para a web, o site e a API. */
export const PLAN_PRICES_CENTS: Record<PaidPlan, Record<BillingCycle, number>> = {
  essential: { monthly: 1099, yearly: 10990 },
  pro: { monthly: 1999, yearly: 19990 },
};
