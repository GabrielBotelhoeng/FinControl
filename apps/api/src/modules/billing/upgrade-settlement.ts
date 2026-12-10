import { createHash } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS } from '@fincontrol/shared';
import { yearlyUpgradeOffer } from '../../domain/plans';
import type { Logger } from '../../infra/logger';
import type { MercadoPagoClient } from '../../infra/mercadopago-client';
import type { BillingRepository } from './billing.repository';

export type SettleAction = 'apply' | 'refund-release';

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
};

/** Pagamento (cartão) ou order (Pix) aprovados. */
const PAID = new Set(['approved', 'processed']);
/** Estornado, cancelado, recusado ou vencido: nada ficou com a gente, e a conta pode ser liberada. */
const RELEASABLE = new Set(['refunded', 'cancelled', 'canceled', 'rejected', 'expired']);

/**
 * Sub-projeto 26 (CodeRabbit PR #50): acerto manual de um upgrade RETIDO, pelo mesmo repositório e a mesma trava da conta
 * da API. Lê a tentativa, o pagamento no Mercado Pago e a assinatura; sem `confirm`, só relata. Com `confirm` igual à
 * impressão digital do relatório, grava: `apply` reajusta a assinatura do cartão para R$ 199,90 anual e aplica o Pro
 * (se a gravação falhar, restaura o preço que estava lá); `refund-release` libera a conta depois do estorno.
 */
export function createUpgradeSettlement(deps: { repo: BillingRepository; mp: MercadoPagoClient; clock: () => Date; logger: Logger }) {
  return {
    async run(input: { userId: string; action: SettleAction; confirm?: string | null }): Promise<SettleReport> {
      const report: SettleReport = {
        userId: input.userId, action: input.action, done: false, fingerprint: null, verdict: 'blocked', reason: null,
        attempt: null, payment: null, subscription: null, quoteCents: null,
      };
      const out = await deps.repo.withAccount(input.userId, async (ops) => {
        const now = deps.clock();
        const attempt = await ops.openUpgrade();
        if (!attempt || attempt.status !== 'held') return { ...report, reason: 'a conta não tem upgrade retido' };
        report.attempt = { method: attempt.method, status: attempt.status, attemptId: attempt.attemptId, paymentId: attempt.paymentId };
        if (!attempt.paymentId) return { ...report, reason: 'a tentativa retida não tem pagamento no Mercado Pago' };

        const paymentId = attempt.paymentId;
        if (attempt.method === 'card') {
          const p = await deps.mp.getPayment(paymentId);
          report.payment = { id: p.id, status: p.status, amountCents: p.amountCents };
        } else {
          const o = await deps.mp.getOrder(paymentId);
          report.payment = { id: o.id, status: o.status, amountCents: o.totalCents };
        }
        const sub = await ops.read();
        report.subscription = sub && {
          status: sub.status, plan: sub.plan, billingCycle: sub.billingCycle ?? null, currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
          pendingPlan: sub.pendingPlan ?? null, pendingCycle: sub.pendingCycle ?? null, paymentMethod: sub.paymentMethod ?? null,
        };
        const offer = yearlyUpgradeOffer(sub, now);
        report.quoteCents = offer?.amountCents ?? null;
        report.fingerprint = fingerprint({ attempt: report.attempt, payment: report.payment, subscription: report.subscription, providerRef: sub?.providerRef ?? null, canceledAt: sub?.canceledAt?.toISOString() ?? null });

        if (input.action === 'apply') {
          if (!PAID.has(report.payment.status)) report.reason = 'o pagamento não está aprovado no Mercado Pago';
          else if (!offer) report.reason = 'o upgrade não vale mais para esta assinatura (estorne e libere)';
          else if (report.payment.amountCents === null || report.payment.amountCents < offer.amountCents) report.reason = 'o valor pago é menor que a diferença devida (estorne e libere)';
        } else if (!RELEASABLE.has(report.payment.status)) {
          report.reason = 'o pagamento ainda não consta como estornado no Mercado Pago: estorne no painel primeiro';
        }
        report.verdict = report.reason ? 'blocked' : 'ready';
        if (!input.confirm || report.verdict === 'blocked') return { ...report };
        if (input.confirm !== report.fingerprint) return { ...report, verdict: 'blocked' as const, reason: 'o estado mudou desde o relatório: rode de novo sem --confirm e confira' };

        if (input.action === 'refund-release') {
          await ops.markUpgradeRejected({ paymentId, key: attempt.attemptId });
          return { ...report, done: true };
        }
        // Aplicar: no cartão, a assinatura vai para R$ 199,90 anual ANTES do Pro; se a gravação falhar, volta o preço.
        const card = sub?.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt ? sub.providerRef : null;
        const before = card ? await deps.mp.getPreapproval(card) : null;
        if (card) await deps.mp.updatePreapproval(card, { amountCents: PLAN_PRICES_CENTS.pro.yearly, frequencyMonths: CYCLE_MONTHS.yearly });
        try {
          await ops.applyUpgrade(paymentId, now, attempt.attemptId);
        } catch (err) {
          if (card && before?.amountCents && before.frequencyMonths) {
            await deps.mp.updatePreapproval(card, { amountCents: before.amountCents, frequencyMonths: before.frequencyMonths as 1 | 12 });
          }
          throw err;
        }
        return { ...report, done: true };
      });
      const result = out ?? { ...report, reason: 'a conta foi apagada' };
      deps.logger.info({ userId: input.userId, action: input.action, done: result.done, verdict: result.verdict, reason: result.reason }, 'acerto manual de upgrade retido');
      return result;
    },
  };
}

function fingerprint(state: unknown): string {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16);
}

/** Argumentos do `billing:settle-upgrade`. `--dry-run` (ou a falta de `--confirm`) nunca grava. */
export function parseSettleArgs(argv: string[]): { userId: string; action: SettleAction; confirm: string | null } {
  const value = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : null;
  };
  const userId = value('--user');
  if (!userId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new Error('informe --user <id da conta>');
  const apply = argv.includes('--apply');
  const release = argv.includes('--refund-release');
  if (apply === release) throw new Error('escolha um: --apply ou --refund-release');
  const confirm = argv.includes('--dry-run') ? null : value('--confirm');
  return { userId: userId.toLowerCase(), action: apply ? 'apply' : 'refund-release', confirm };
}
