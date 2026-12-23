import { z } from 'zod';
import { todayInSaoPaulo, type DateOnly } from '../dates';
import { PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '../prices';

/** Sub-projetos 24 e 25: assinatura e plano efetivo. `incomplete` = conta nova esperando o cartão ou o Pix (M5). */
export type SubscriptionStatus = 'incomplete' | 'trial' | 'active' | 'expired' | 'courtesy';
/** O que a conta usa agora: o plano, ou `blocked` (sem plano, P4). */
export type EffectivePlan = PaidPlan | 'blocked';
export type PaymentMethod = 'card' | 'pix';

// Preços e os dois tipos moram em `prices.ts` (sem zod, para o site; sub-projeto 26) e continuam saindo daqui.
export { PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '../prices';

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
  /** Sub-projeto 26 (U8): a cotação do upgrade Essencial anual -> Pro anual; nula quando ele não é oferecido. */
  yearlyUpgrade: YearlyUpgradeDTO | null;
  /**
   * Sub-projeto 26 (CodeRabbit PR #50): o pagamento da diferença mais recente que ainda não virou Pro. `pending` em
   * análise ou com o Pix em aberto; `rejected` recusado (a web volta o formulário); `held` pago e retido para acerto
   * manual (a web mostra o aviso, sem formulário). Nulo sem pagamento, ou depois de aplicado.
   */
  upgradePayment: UpgradePaymentDTO | null;
};

export type UpgradePaymentDTO = {
  method: 'card' | 'pix';
  status: 'pending' | 'rejected' | 'held';
  detail: string | null;
  /** Id estável da tentativa (o mesmo da resposta do POST /billing/upgrade): a chave no cartão, a order no Pix. */
  attemptId: string;
  /**
   * Tentativa no cartão pendente SEM pagamento criado no Mercado Pago (a resposta se perdeu): a web oferece "Tentar de
   * novo" com o cartão de novo no Brick e `attemptId`, e a API usa a mesma chave de idempotência.
   */
  resumable: boolean;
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

/**
 * Resposta do `POST /billing/pix` no lugar do QR quando a order já está paga. `approved`: o plano já vale; `pending`: o
 * aviso do Mercado Pago ainda vai aplicar; `held`: nada vai aplicar sozinho, o acerto é manual (`detail` é o texto para a pessoa).
 */
export type PixPaidDTO = { status: 'approved' | 'pending'; attemptId: string } | { status: 'held'; attemptId: string; detail: string };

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

/**
 * Sub-projeto 26 (U1): diferença proporcional do upgrade Essencial anual -> Pro anual. Conta os dias pelo calendário de
 * São Paulo, de hoje até o vencimento (`daysLeft`), sobre os dias do ano pago (`periodDays`: 365, ou 366 com 29/02).
 * Mínimo cobrado R$ 1,00 e nunca mais que a diferença cheia. Nulo se falta menos de 1 dia (vence hoje ou já venceu):
 * aí o upgrade fica para a renovação. A web e a API usam esta mesma conta.
 */
export function yearlyUpgradeQuote(periodEnd: Date, now: Date): { amountCents: number; daysLeft: number; periodDays: number } | null {
  const end = todayInSaoPaulo(periodEnd);
  const daysLeft = daysBetween(todayInSaoPaulo(now), end);
  if (daysLeft < 1) return null;
  const periodDays = daysBetween(oneYearBefore(end), end);
  const full = PLAN_PRICES_CENTS.pro.yearly - PLAN_PRICES_CENTS.essential.yearly;
  const amountCents = Math.min(full, Math.max(MIN_UPGRADE_CENTS, Math.round((full * Math.min(daysLeft, periodDays)) / periodDays)));
  return { amountCents, daysLeft, periodDays };
}

/** U1: o mínimo cobrado pela diferença. */
export const MIN_UPGRADE_CENTS = 100;

const utcOf = (d: DateOnly) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const daysBetween = (from: DateOnly, to: DateOnly) => Math.round((utcOf(to) - utcOf(from)) / 86_400_000);
/** O mesmo dia um ano antes; 29/02 vira 28/02. */
function oneYearBefore(d: DateOnly): DateOnly {
  const year = Number(d.slice(0, 4)) - 1;
  const month = Number(d.slice(5, 7));
  const day = Math.min(Number(d.slice(8, 10)), new Date(Date.UTC(year, month, 0)).getUTCDate());
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Sub-projeto 26 (U2): a diferença no Pix (QR na tela) ou num pagamento avulso no cartão (token do Brick). */
export const upgradeSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('pix') }),
  z.object({
    method: z.literal('card'),
    cardToken,
    paymentMethodId: z.string().trim().min(1).max(50),
    cardLast4,
    /** Retomar a tentativa sem pagamento criado (`upgradePayment.resumable`), com a mesma chave (CodeRabbit PR #50). */
    attemptId: z.string().trim().min(1).max(64).optional(),
  }),
]);
export type UpgradeInput = z.infer<typeof upgradeSchema>;

/**
 * Resposta do upgrade no cartão: `approved` já virou Pro; `pending` vira com o aviso do Mercado Pago. Também é a resposta
 * do Pix do upgrade, no lugar do QR, quando a order já está paga: aí os dois dizem que o dinheiro entrou.
 */
export type CardUpgradeDTO = { status: 'approved' | 'pending'; attemptId: string };

/** Pix da diferença do upgrade: o QR e o id da tentativa (a própria order). */
export type UpgradePixDTO = PixChargeDTO & { attemptId: string };

/** Cotação do upgrade no resumo (U8): não nula só quando o upgrade imediato é oferecido. */
export type YearlyUpgradeDTO = { amountCents: number; daysLeft: number; periodEnd: string };

/** Sub-projeto 26: `code` dos 409 do upgrade. Já há um pagamento da diferença em aberto. */
export const UPGRADE_IN_PROGRESS = 'upgrade_in_progress';
/** Sub-projeto 26: o cartão foi aprovado, mas o Pro não pôde ser aplicado; o acerto é manual. */
export const UPGRADE_HELD = 'upgrade_held';
/** Sub-projeto 26: o `attemptId` enviado não é o da tentativa retomável de agora; a web recarrega o resumo. */
export const UPGRADE_ATTEMPT_CHANGED = 'upgrade_attempt_changed';

/** `code` dos 402 da API. */
export const PLAN_REQUIRED = 'plan_required';
export const SUBSCRIPTION_EXPIRED = 'subscription_expired';
