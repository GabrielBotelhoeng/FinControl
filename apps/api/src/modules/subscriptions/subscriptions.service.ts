import type { BillingDTO, EffectivePlan, SubscriptionDTO } from '@fincontrol/shared';
import { DAY_MS, daysLeft, deleteAtOf, effectivePlan, GRACE_DAYS, PIX_RENEWAL_NOTICE_DAYS, planNow, trialEndFrom, yearlyUpgradeOffer, type SubscriptionState } from '../../domain/plans';
import type { Logger } from '../../infra/logger';
import type { Notifier } from '../../infra/notifier';
import type { AuthClaims } from '../../infra/token-verifier';
import type { ProfileService } from '../profile/profile.service';
import { REFUSED, UPGRADE_FAILED, UPGRADE_HELD_MESSAGE } from '../billing/billing.service';
import type { SubscriptionsRepository } from './subscriptions.repository';

export type SubscriptionsServiceDeps = {
  repo: SubscriptionsRepository;
  profile: Pick<ProfileService, 'deleteAccountAuthFirstIf'>;
  notifier: Notifier;
  clock: () => Date;
  enforced: boolean;
  courtesyEmails: readonly string[];
  logger: Logger;
  /** Sub-projeto 25: o Mercado Pago está configurado. */
  billingAvailable?: boolean;
  /** Contas apagadas por rodada (padrão 50); os testes usam um lote menor. */
  deleteBatch?: number;
};

export type Access = { plan: EffectivePlan; deleteAt: Date | null };

/** Lote pequeno por execução: cada exclusão também chama o Supabase Auth, e a função tem tempo limitado. */
const DELETE_BATCH = 50;
/** O QR do Pix da diferença vale 30 minutos (como o do anual). */
const PIX_UPGRADE_MINUTES = 30;

export function createSubscriptionsService(deps: SubscriptionsServiceDeps) {
  /**
   * A linha da conta, criada se faltar, e alinhada com a lista de cortesia (P8). `null` = demo (P10). Sem linha: com a
   * chave ligada, a regra da conta nova (P3, P8, P9); desligada, o teste "a partir do lançamento" (P12).
   */
  async function load(claims: AuthClaims): Promise<SubscriptionState | null> {
    if (claims.isAnonymous) return null;
    const now = deps.clock();
    let sub = await deps.repo.find(claims.userId);
    if (!sub) {
      if (deps.enforced) await deps.repo.createInitial(claims, { now, courtesyEmails: deps.courtesyEmails, enforced: true });
      else await deps.repo.ensureLegacy(claims.userId, claims.email, now);
      sub = await deps.repo.find(claims.userId);
    }
    const email = claims.email?.trim().toLowerCase() || null;
    if (!sub || !email) return sub;
    const listed = deps.courtesyEmails.includes(email);
    if (listed && sub.status !== 'courtesy') {
      // Só grava se o estado não mudou desde a leitura (ex.: a rotina apagou a conta no meio); senão, vale o que está lá.
      if (await deps.repo.setCourtesy(claims.userId, sub.status)) {
        return { status: 'courtesy', plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null };
      }
      return deps.repo.find(claims.userId);
    }
    if (!listed && sub.status === 'courtesy') {
      const trialEndsAt = trialEndFrom(now);
      await deps.repo.leaveCourtesy(claims.userId, email, trialEndsAt, now);
      deps.logger.info({ userId: claims.userId }, 'conta saiu da lista de cortesia e voltou ao teste');
      return { ...sub, status: 'trial', trialEndsAt };
    }
    return sub;
  }

  /** Sub-projeto 26 (CodeRabbit PR #50): o pagamento da diferença que ainda não virou Pro; o Pix vencido some. */
  async function upgradePaymentOf(userId: string, now: Date): Promise<BillingDTO['upgradePayment']> {
    const attempt = await deps.repo.upgradeAttempt(userId);
    if (!attempt || attempt.status === 'applied') return null;
    const { method, attemptId } = attempt;
    if (attempt.status === 'rejected') return { method, status: 'rejected', detail: REFUSED, attemptId, resumable: false };
    // Para a web é o mesmo caso (encerra a espera e volta o formulário); só o motivo muda.
    if (attempt.status === 'failed') return { method, status: 'rejected', detail: UPGRADE_FAILED, attemptId, resumable: false };
    if (attempt.status === 'held') return { method, status: 'held', detail: UPGRADE_HELD_MESSAGE, attemptId, resumable: false };
    if (attempt.method === 'pix' && now.getTime() - attempt.createdAt.getTime() >= PIX_UPGRADE_MINUTES * 60_000) return null;
    return { method, status: 'pending', detail: null, attemptId, resumable: method === 'card' && attempt.paymentId === null };
  }

  /** Sub-projeto 26: a cotação só aparece quando dá para pagar (credenciais e a chave ligada) e o upgrade vale. */
  function yearlyUpgradeOf(sub: SubscriptionState, now: Date): BillingDTO['yearlyUpgrade'] {
    if (!(deps.billingAvailable ?? false) || !deps.enforced) return null;
    const offer = yearlyUpgradeOffer(sub, now);
    return offer ? { amountCents: offer.amountCents, daysLeft: offer.daysLeft, periodEnd: offer.periodEnd.toISOString() } : null;
  }

  function billingOf(sub: SubscriptionState, now: Date): Omit<BillingDTO, 'upgradePayment'> {
    const end = sub.currentPeriodEnd;
    const pixRenewalDue =
      sub.paymentMethod === 'pix' && sub.status === 'active' && end !== null && end > now && end.getTime() - now.getTime() <= PIX_RENEWAL_NOTICE_DAYS * DAY_MS;
    return {
      // Dá para criar um pagamento: credenciais e a cobrança ligada, como no `subscribe` e no `pix` (CodeRabbit PR #49).
      available: (deps.billingAvailable ?? false) && deps.enforced,
      paymentMethod: sub.paymentMethod ?? null,
      paidPlan: sub.status === 'courtesy' ? null : planNow(sub, now).plan,
      paidPixOrderId: sub.paymentMethod === 'pix' ? (sub.providerRef ?? null) : null,
      yearlyUpgrade: yearlyUpgradeOf(sub, now),
      currentPeriodEnd: end?.toISOString() ?? null,
      cardLast4: sub.cardLast4 ?? null,
      pendingPlan: planNow(sub, now).pendingPlan,
      pendingCycle: planNow(sub, now).pendingCycle,
      canceledAt: sub.canceledAt?.toISOString() ?? null,
      pixRenewalDue,
    };
  }

  return {
    /** O que o middleware usa em toda requisição. Com a chave desligada (P11), nenhuma consulta: Pro, como antes. */
    async access(claims: AuthClaims): Promise<Access> {
      if (!deps.enforced) return { plan: 'pro', deleteAt: null };
      const sub = await load(claims);
      const now = deps.clock();
      return { plan: effectivePlan(sub, now, true), deleteAt: deleteAtOf(sub, now, true) };
    },

    async summary(claims: AuthClaims): Promise<SubscriptionDTO> {
      const sub = await load(claims);
      const now = deps.clock();
      const plan = effectivePlan(sub, now, deps.enforced);
      const deleteAt = deleteAtOf(sub, now, deps.enforced);
      const trialEndsAt = sub?.status === 'trial' ? sub.trialEndsAt : null;
      return {
        status: sub?.status ?? 'courtesy',
        plan,
        billingCycle: sub?.billingCycle ?? null,
        trialEndsAt: trialEndsAt?.toISOString() ?? null,
        trialDaysLeft: trialEndsAt && plan !== 'blocked' ? daysLeft(trialEndsAt, now) : null,
        deleteAt: deleteAt?.toISOString() ?? null,
        daysUntilDelete: deleteAt ? daysLeft(deleteAt, now) : null,
        enforced: deps.enforced,
        proData: plan === 'essential' ? await deps.repo.proDataCounts(claims.userId) : null,
        billing: sub ? { ...billingOf(sub, now), upgradePayment: await upgradePaymentOf(claims.userId, now) } : null,
      };
    },

    /** Rotina diária (P4): expira quem terminou e apaga quem está bloqueado há mais de 30 dias. Desligada, não faz nada. */
    async runDaily(): Promise<{ enforced: boolean; expired: number; deleted: number; failed: number }> {
      let deleted = 0;
      let failed = 0;
      // Um orçamento por rodada (CodeRabbit PR #49): as pendentes usam no máximo a metade (25 de 50), e as expiradas
      // ficam com o resto, nunca menos que a outra metade, para pendentes que falham sempre não tomarem todas as vagas.
      const total = deps.deleteBatch ?? DELETE_BATCH;
      let budget = total;
      // Primeiro, as exclusões que pararam depois do Auth (a pessoa já não consegue entrar para pedir de novo). Roda
      // mesmo com a chave desligada: o DELETE /me existe nos dois modos (CodeRabbit PR #49).
      for (const userId of await deps.repo.pendingDeletions(Math.ceil(total / 2))) {
        budget -= 1;
        try {
          if (!(await deps.profile.deleteAccountAuthFirstIf(userId, async () => true))) continue;
          deleted += 1;
          deps.logger.info({ userId }, 'exclusão de conta pendente terminada');
        } catch (err) {
          failed += 1;
          deps.logger.error({ err, userId }, 'falha ao terminar a exclusão pendente');
        }
      }
      // Expirar e apagar por idade seguem atrás da chave.
      if (!deps.enforced) return { enforced: false, expired: 0, deleted, failed };
      const now = deps.clock();
      const switched = await deps.repo.applyPixRenewals(now);
      if (switched.length) deps.logger.info({ count: switched.length }, 'troca de plano agendada no Pix aplicada');
      const expired = await deps.repo.expireDue(now);
      for (const { userId, expiredAt } of expired) {
        // P5: a porta fica pronta; um aviso que falha nunca impede a rotina.
        await deps.notifier
          .subscriptionExpired({ userId, deleteAt: new Date(expiredAt.getTime() + GRACE_DAYS * DAY_MS) })
          .catch((err: unknown) => deps.logger.error({ err, userId }, 'falha ao avisar o fim da assinatura'));
      }
      const cutoff = new Date(now.getTime() - GRACE_DAYS * DAY_MS);
      const ids = budget > 0 ? await deps.repo.expiredBefore(cutoff, budget) : [];
      for (const userId of ids) {
        try {
          // Confere de novo sob a trava: quem virou cortesia (ou pagou) desde a seleção fica (CodeRabbit PR #48).
          if (!(await deps.profile.deleteAccountAuthFirstIf(userId, (tx) => deps.repo.stillExpiredBefore(tx, userId, cutoff)))) continue;
          deleted += 1;
          // Só o id: nada de e-mail ou nome no log (spec, rotina diária).
          deps.logger.info({ userId }, 'conta apagada depois de 30 dias sem assinatura');
        } catch (err) {
          failed += 1;
          deps.logger.error({ err, userId }, 'falha ao apagar conta sem assinatura');
          // Para o fim da fila: contas que falham sempre não impedem as outras de serem tentadas.
          await deps.repo.touch(userId).catch((touchErr: unknown) => deps.logger.error({ err: touchErr, userId }, 'falha ao mover a conta para o fim da fila'));
        }
      }
      return { enforced: true, expired: expired.length, deleted, failed };
    },
  };
}

export type SubscriptionsService = ReturnType<typeof createSubscriptionsService>;
