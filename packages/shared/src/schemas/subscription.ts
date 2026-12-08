import { z } from 'zod';

/** Sub-projetos 24 e 25: assinatura e plano efetivo. `incomplete` = conta nova esperando o cartão ou o Pix (M5). */
export type SubscriptionStatus = 'incomplete' | 'trial' | 'active' | 'expired' | 'courtesy';
export type PaidPlan = 'essential' | 'pro';
/** O que a conta usa agora: o plano, ou `blocked` (sem plano, P4). */
export type EffectivePlan = PaidPlan | 'blocked';
export type BillingCycle = 'monthly' | 'yearly';
export type PaymentMethod = 'card' | 'pix';

/** P1: preços em centavos. Fonte única para a web e a API. */
export const PLAN_PRICES_CENTS: Record<PaidPlan, Record<BillingCycle, number>> = {
  essential: { monthly: 1099, yearly: 10990 },
  pro: { monthly: 1999, yearly: 19990 },
};

export const CYCLE_MONTHS: Record<BillingCycle, 1 | 12> = { monthly: 1, yearly: 12 };

/** O plano e o ciclo de uma assinatura do Mercado Pago, pelo valor e pela frequência dela. Nulo se não bate com nenhum. */
export function planFromPrice(cents: number | null, months: number | null): { plan: PaidPlan; cycle: BillingCycle } | null {
  for (const plan of ['essential', 'pro'] as const) {
    for (const cycle of ['monthly', 'yearly'] as const) {
      if (PLAN_PRICES_CENTS[plan][cycle] === cents && CYCLE_MONTHS[cycle] === months) return { plan, cycle };
    }
  }
  return null;
}

/** Prévia do upgrade (P7): só contagens, nunca o conteúdo. */
export type ProDataCountsDTO = { assets: number; debts: number; loans: number; transactions: number };

/** Sub-projeto 25: a cobrança, para o Perfil e a tela de planos. */
export type BillingDTO = {
  /** O Mercado Pago está configurado na API (sem ele, a web mostra "pagamento indisponível"). */
  available: boolean;
  paymentMethod: PaymentMethod | null;
  /** O plano pago escolhido (no teste, o que será cobrado no 8º dia). */
  paidPlan: PaidPlan | null;
  /** Fim do período pago (ISO): próxima cobrança no cartão, vencimento no Pix. */
  currentPeriodEnd: string | null;
  cardLast4: string | null;
  pendingPlan: PaidPlan | null;
  pendingCycle: BillingCycle | null;
  /** Assinatura do cartão cancelada (ISO): o acesso segue até o fim do período. */
  canceledAt: string | null;
  /** Pix anual a 7 dias (ou menos) do fim: faixa para pagar o próximo ano (M4). */
  pixRenewalDue: boolean;
  /**
   * Id da última order de Pix aprovada e aplicada (o mesmo `orderId` do `PixChargeDTO`); nulo fora do Pix. A web
   * confirma o QR pela order, não pelo plano, que numa renovação antecipada para outro plano só muda depois
   * (CodeRabbit PR #49).
   */
  paidPixOrderId: string | null;
};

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
  /** Nulo na demo (P10). */
  billing: BillingDTO | null;
};

/** QR code do Pix anual (M4). */
export type PixChargeDTO = { orderId: string; qrCode: string; qrCodeBase64: string; expiresAt: string };

const plan = z.enum(['essential', 'pro']);
const cycle = z.enum(['monthly', 'yearly']);
/** O `card_token` do Brick: uso único, nunca guardado. */
const cardToken = z.string().trim().min(1).max(200);
const cardLast4 = z.string().regex(/^\d{4}$/).optional();

export const subscribeSchema = z.object({ plan, cycle, cardToken, cardLast4 });
export const pixSchema = z.object({ plan });
export const changePlanSchema = z.object({ plan, cycle });
export const cardSchema = z.object({ cardToken, cardLast4 });

export type SubscribeInput = z.infer<typeof subscribeSchema>;
export type PixInput = z.infer<typeof pixSchema>;
export type ChangePlanInput = z.infer<typeof changePlanSchema>;
export type CardInput = z.infer<typeof cardSchema>;

/** `code` dos 402 da API. */
export const PLAN_REQUIRED = 'plan_required';
export const SUBSCRIPTION_EXPIRED = 'subscription_expired';
