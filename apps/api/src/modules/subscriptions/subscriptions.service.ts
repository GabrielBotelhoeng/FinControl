import type { EffectivePlan, SubscriptionDTO } from '@fincontrol/shared';
import { daysLeft, deleteAtOf, effectivePlan, trialEndFrom, type SubscriptionState } from '../../domain/plans';
import type { Logger } from '../../infra/logger';
import type { Notifier } from '../../infra/notifier';
import type { AuthClaims } from '../../infra/token-verifier';
import type { ProfileService } from '../profile/profile.service';
import type { SubscriptionsRepository } from './subscriptions.repository';

export type SubscriptionsServiceDeps = {
  repo: SubscriptionsRepository;
  profile: Pick<ProfileService, 'deleteAccount'>;
  notifier: Notifier;
  clock: () => Date;
  enforced: boolean;
  courtesyEmails: readonly string[];
  logger: Logger;
};

export type Access = { plan: EffectivePlan; deleteAt: Date | null };

export function createSubscriptionsService(deps: SubscriptionsServiceDeps) {
  /** A linha da conta, criada se faltar (P12) e alinhada com a lista de cortesia (P8). `null` = demo (P10). */
  async function load(claims: AuthClaims): Promise<SubscriptionState | null> {
    if (claims.isAnonymous) return null;
    const now = deps.clock();
    let sub = await deps.repo.find(claims.userId);
    if (!sub) {
      await deps.repo.ensureLegacy(claims.userId, claims.email, now);
      sub = await deps.repo.find(claims.userId);
    }
    const email = claims.email?.trim().toLowerCase() || null;
    if (!sub || !email) return sub;
    const listed = deps.courtesyEmails.includes(email);
    if (listed && sub.status !== 'courtesy') {
      await deps.repo.setCourtesy(claims.userId);
      return { status: 'courtesy', plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null };
    }
    if (!listed && sub.status === 'courtesy') {
      const trialEndsAt = trialEndFrom(now);
      await deps.repo.leaveCourtesy(claims.userId, trialEndsAt);
      deps.logger.info({ userId: claims.userId }, 'conta saiu da lista de cortesia e voltou ao teste');
      return { ...sub, status: 'trial', trialEndsAt };
    }
    return sub;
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
      };
    },
  };
}

export type SubscriptionsService = ReturnType<typeof createSubscriptionsService>;
