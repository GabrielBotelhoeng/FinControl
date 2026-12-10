import { createHash } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS } from '@fincontrol/shared';
import { yearlyUpgradeOffer, type SubscriptionState } from '../../domain/plans';
import type { Logger } from '../../infra/logger';
import type { MercadoPagoClient } from '../../infra/mercadopago-client';
import type { BillingRepository } from './billing.repository';

export type SettleAction = 'apply' | 'refund-release' | 'fix-price';

type Price = { amountCents: number; frequencyMonths: number };

/** O que o comando viu e decidiu. Sem `--confirm`, nada é gravado (é o relatório para conferir). */
export type SettleReport = {
  userId: string;
  action: SettleAction;
  /** Verdadeiro quando o comando gravou (com `--confirm` igual à impressão digital). */
  done: boolean;
  /** Impressão digital do estado lido: o `--confirm` precisa ser igual, senão o estado mudou e nada é gravado. */
  fingerprint: string | null;
  verdict: 'ready' | 'blocked';
  reason: string | null;
  attempt: { method: string; status: string; attemptId: string; paymentId: string | null } | null;
  payment: { id: string; status: string; amountCents: number | null } | null;
  subscription: {
    status: string;
    plan: string | null;
    billingCycle: string | null;
    currentPeriodEnd: string | null;
    pendingPlan: string | null;
    pendingCycle: string | null;
    paymentMethod: string | null;
  } | null;
  /** A diferença devida agora (`yearlyUpgradeQuote`), ou nulo se o upgrade não vale mais. */
  quoteCents: number | null;
  /** Assinatura do cartão: o preço no Mercado Pago, o que o banco diz que a renovação cobra e se não batem. */
  price: { mercadoPago: Price; expected: Price | null; mismatch: boolean } | null;
};

/** Pagamento (cartão) ou order (Pix) aprovados. */
const PAID = new Set(['approved', 'processed']);
/** Estornado, cancelado, recusado ou vencido: nada ficou com a gente, e a conta pode ser liberada. */
const RELEASABLE = new Set(['refunded', 'cancelled', 'canceled', 'rejected', 'expired']);
/** O comando fala com o Mercado Pago dentro da transação da conta: mais folga que a API (30 s). */
const COMMAND_TIMEOUT_MS = 120_000;
export const INCONSISTENT = 'ESTADO INCONSISTENTE: rode --dry-run';

/** O que a próxima renovação deve cobrar, pelo banco: a troca agendada, senão o plano e o ciclo de agora. */
function expectedPrice(sub: SubscriptionState): Price | null {
  const plan = sub.pendingPlan ?? sub.plan;
  const cycle = sub.pendingCycle ?? sub.billingCycle ?? null;
  return plan && cycle ? { amountCents: PLAN_PRICES_CENTS[plan][cycle], frequencyMonths: CYCLE_MONTHS[cycle] } : null;
}

/**
 * Sub-projeto 26 (CodeRabbit PR #50): acerto manual de um upgrade RETIDO e conferência do preço da assinatura, pelo
 * mesmo repositório e a mesma trava da conta da API, numa transação só (com o Mercado Pago dentro). Sem `confirm`, só
 * relata. Com `confirm` igual à impressão digital, grava. Nunca compensa sozinho: se algo falha depois de mexer no
 * Mercado Pago, sai com `ESTADO INCONSISTENTE`, e o relatório seguinte mostra o descompasso (`--fix-price` alinha).
 */
export function createUpgradeSettlement(deps: { repo: BillingRepository; mp: MercadoPagoClient; clock: () => Date; logger: Logger }) {
  return {
    async run(input: { userId: string; action: SettleAction; confirm?: string | null }): Promise<SettleReport> {
      const report: SettleReport = {
        userId: input.userId, action: input.action, done: false, fingerprint: null, verdict: 'blocked', reason: null,
        attempt: null, payment: null, subscription: null, quoteCents: null, price: null,
      };
      let touchedMp = false;
      try {
        const out = await deps.repo.withAccount(
          input.userId,
          async (ops) => {
            const now = deps.clock();
            const sub = await ops.read();
            const r: SettleReport = { ...report };
            r.subscription = sub && {
              status: sub.status, plan: sub.plan, billingCycle: sub.billingCycle ?? null, currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
              pendingPlan: sub.pendingPlan ?? null, pendingCycle: sub.pendingCycle ?? null, paymentMethod: sub.paymentMethod ?? null,
            };
            const card = sub?.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt ? sub.providerRef : null;
            if (sub && card) {
              const pre = await deps.mp.getPreapproval(card);
              const mercadoPago = { amountCents: pre.amountCents ?? 0, frequencyMonths: pre.frequencyMonths ?? 0 };
              const expected = expectedPrice(sub);
              r.price = { mercadoPago, expected, mismatch: !expected || expected.amountCents !== mercadoPago.amountCents || expected.frequencyMonths !== mercadoPago.frequencyMonths };
            }
            const attempt = await ops.openUpgrade();
            if (attempt) r.attempt = { method: attempt.method, status: attempt.status, attemptId: attempt.attemptId, paymentId: attempt.paymentId };
            const held = attempt?.status === 'held' && attempt.paymentId ? attempt : null;
            if (held) {
              if (held.method === 'card') {
                const p = await deps.mp.getPayment(held.paymentId!);
                r.payment = { id: p.id, status: p.status, amountCents: p.amountCents };
              } else {
                const o = await deps.mp.getOrder(held.paymentId!);
                r.payment = { id: o.id, status: o.status, amountCents: o.totalCents };
              }
            }
            const offer = yearlyUpgradeOffer(sub, now);
            r.quoteCents = offer?.amountCents ?? null;
            r.fingerprint = createHash('sha256')
              .update(JSON.stringify({ a: r.attempt, p: r.payment, s: r.subscription, m: r.price, ref: sub?.providerRef ?? null, c: sub?.canceledAt?.toISOString() ?? null }))
              .digest('hex')
              .slice(0, 16);

            if (input.action === 'fix-price') {
              if (!r.price) r.reason = 'a conta não tem assinatura no cartão em vigor';
              else if (!r.price.expected) r.reason = 'o banco não diz o plano e o ciclo da renovação: revise com a equipe';
              else if (!r.price.mismatch) r.reason = 'o preço no Mercado Pago já bate com o banco';
            } else if (!held || !r.payment) {
              r.reason = attempt?.status === 'held' ? 'a tentativa retida não tem pagamento no Mercado Pago' : 'a conta não tem upgrade retido';
            } else if (input.action === 'apply') {
              if (!PAID.has(r.payment.status)) r.reason = 'o pagamento não está aprovado no Mercado Pago';
              else if (!offer) r.reason = 'o upgrade não vale mais para esta assinatura (estorne e libere)';
              else if (r.payment.amountCents === null || r.payment.amountCents < offer.amountCents) r.reason = 'o valor pago é menor que a diferença devida (estorne e libere)';
              else if (r.price?.mismatch) r.reason = 'o preço no Mercado Pago não bate com o banco: rode --fix-price antes';
            } else if (!RELEASABLE.has(r.payment.status)) {
              r.reason = 'o pagamento ainda não consta como estornado no Mercado Pago: estorne no painel primeiro';
            } else if (r.price?.mismatch) {
              // Liberar com o preço fora do banco deixaria a renovação cobrando outro plano (CodeRabbit PR #50).
              r.reason = 'o preço no Mercado Pago não bate com o banco: rode --fix-price antes';
            }
            r.verdict = r.reason ? 'blocked' : 'ready';
            // Com --confirm, o estado diferente do relatório vem antes de qualquer outro motivo.
            if (input.confirm && input.confirm !== r.fingerprint) return { ...r, verdict: 'blocked' as const, reason: 'o estado mudou desde o relatório: rode de novo sem --confirm e confira' };
            if (!input.confirm || r.verdict === 'blocked') return r;

            if (input.action === 'fix-price') {
              touchedMp = true;
              await deps.mp.updatePreapproval(card!, { amountCents: r.price!.expected!.amountCents, frequencyMonths: r.price!.expected!.frequencyMonths as 1 | 12 });
              return { ...r, done: true };
            }
            if (input.action === 'refund-release') {
              await ops.markUpgradeRejected({ paymentId: held!.paymentId!, key: held!.attemptId });
              return { ...r, done: true };
            }
            // Aplicar: no cartão, a assinatura vai para R$ 199,90 anual ANTES do Pro, na mesma transação.
            if (card) {
              touchedMp = true;
              await deps.mp.updatePreapproval(card, { amountCents: PLAN_PRICES_CENTS.pro.yearly, frequencyMonths: CYCLE_MONTHS.yearly });
            }
            await ops.applyUpgrade(held!.paymentId!, now, held!.attemptId);
            return { ...r, done: true };
          },
          { timeoutMs: COMMAND_TIMEOUT_MS },
        );
        const result = out ?? { ...report, reason: 'a conta foi apagada' };
        deps.logger.info({ userId: input.userId, action: input.action, done: result.done, verdict: result.verdict, reason: result.reason }, 'acerto manual de upgrade');
        return result;
      } catch (err) {
        // Nada de compensação automática: depois de mexer no Mercado Pago, quem decide é o relatório seguinte.
        if (touchedMp) {
          deps.logger.error({ userId: input.userId, action: input.action, err: err instanceof Error ? err.message : String(err) }, INCONSISTENT);
          throw new Error(`${INCONSISTENT} (${err instanceof Error ? err.message : String(err)})`, { cause: err });
        }
        throw err;
      }
    },
  };
}

/** Argumentos do `billing:settle-upgrade`. `--dry-run` (ou a falta de `--confirm`) nunca grava. */
export function parseSettleArgs(argv: string[]): { userId: string; action: SettleAction; confirm: string | null } {
  const value = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : null;
  };
  const userId = value('--user');
  if (!userId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new Error('informe --user <id da conta>');
  const actions = (['apply', 'refund-release', 'fix-price'] as const).filter((a) => argv.includes(`--${a}`));
  if (actions.length !== 1) throw new Error('escolha um: --apply, --refund-release ou --fix-price');
  const confirm = argv.includes('--dry-run') ? null : value('--confirm');
  return { userId: userId.toLowerCase(), action: actions[0]!, confirm };
}
