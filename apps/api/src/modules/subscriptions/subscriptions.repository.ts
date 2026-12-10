import { createHash } from 'node:crypto';
import type { ProDataCountsDTO, SubscriptionStatus } from '@fincontrol/shared';
import { BILLING_GRACE_DAYS, trialEndFrom, type SubscriptionState } from '../../domain/plans';
import type { Prisma } from '../../generated/prisma/client';
import type { Db, DbClient } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';
import { readUpgradeAttempt, type UpgradeAttempt } from '../billing/billing.repository';
import type { AuthClaims } from '../../infra/token-verifier';

/** P9: o mesmo hash do SQL da migration (sha256 de lower(trim(email)), em hex). */
export const emailHash = (email: string): string => createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');

const normalize = (email: string | null): string | null => email?.trim().toLowerCase() || null;

const SELECT = {
  status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true, createdAt: true,
  providerRef: true, paymentMethod: true, cardLast4: true, pendingPlan: true, pendingCycle: true, pendingFrom: true, canceledAt: true,
} as const;

const NO_DATES = {
  plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null, pendingPlan: null, pendingCycle: null,
} as const;

/**
 * A linha da conta nova (P3, P8, P9; sub-projeto 25, M5), na mesma transação que cria o perfil. Cortesia pela lista;
 * se o e-mail já testou, nasce bloqueada. Senão: com a chave ligada, "aguardando pagamento" (o teste começa quando o
 * cartão é cadastrado); desligada, o teste de 7 dias como no sub-projeto 24. A demo não tem linha (P10).
 */
export async function createInitialSubscription(
  tx: DbClient,
  claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>,
  opts: { now: Date; courtesyEmails: readonly string[]; enforced: boolean },
): Promise<void> {
  if (claims.isAnonymous) return;
  const email = normalize(claims.email);
  let data: Prisma.SubscriptionCreateManyInput;
  if (email && opts.courtesyEmails.includes(email)) {
    data = { userId: claims.userId, status: 'courtesy' };
  } else if (opts.enforced) {
    const used = email !== null && (await tx.trialHistory.count({ where: { emailHash: emailHash(email) } })) > 0;
    data = used ? { userId: claims.userId, status: 'expired', expiredAt: opts.now } : { userId: claims.userId, status: 'incomplete' };
  } else {
    // `skipDuplicates` + `count`: duas contas com o mesmo e-mail ao mesmo tempo não ganham dois testes.
    const firstTrial =
      email === null ||
      (await tx.trialHistory.createMany({ data: [{ emailHash: emailHash(email), usedAt: opts.now }], skipDuplicates: true })).count === 1;
    data = firstTrial
      ? { userId: claims.userId, status: 'trial', trialEndsAt: trialEndFrom(opts.now) }
      : { userId: claims.userId, status: 'expired', expiredAt: opts.now };
  }
  await tx.subscription.createMany({ data: [data], skipDuplicates: true });
}

export function createSubscriptionsRepository(db: Db) {
  return {
    find(userId: string): Promise<SubscriptionState | null> {
      return db.subscription.findUnique({ where: { userId }, select: SELECT });
    },
    /** Conta real sem linha com a chave ligada (ex.: demo convertida no mesmo id): a mesma regra da conta nova. */
    async createInitial(
      claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>,
      opts: { now: Date; courtesyEmails: readonly string[]; enforced: boolean },
    ): Promise<void> {
      await db.$transaction((tx) => createInitialSubscription(tx, claims, opts));
    },
    /**
     * Conta criada antes deste sub-projeto e sem linha, com a chave desligada (entre a migration e o lançamento): mesmo
     * tratamento do preenchimento da migration (P12), teste "a partir do lançamento" e o e-mail no histórico (P9).
     * Depois do lançamento isso seria Pro sem fim; por isso só vale com a chave desligada.
     */
    async ensureLegacy(userId: string, email: string | null, now: Date): Promise<void> {
      const normalized = normalize(email);
      await db.$transaction(async (tx) => {
        if (normalized) await tx.trialHistory.createMany({ data: [{ emailHash: emailHash(normalized), usedAt: now }], skipDuplicates: true });
        await tx.subscription.createMany({ data: [{ userId, status: 'trial', trialEndsAt: null }], skipDuplicates: true });
      });
    },
    /**
     * Vira cortesia (P8) só se o estado ainda for o lido (`from`), sob a trava do perfil que a rotina diária também pega
     * antes de apagar (CodeRabbit PR #48). Devolve se gravou.
     */
    async setCourtesy(userId: string, from: SubscriptionStatus): Promise<boolean> {
      return db.$transaction(async (tx) => {
        await lockProfile(tx, userId);
        // Conta já lembrada pela rotina (passo A da exclusão) não volta como cortesia.
        if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return false;
        const { count } = await tx.subscription.updateMany({ where: { userId, status: from }, data: { status: 'courtesy', ...NO_DATES } });
        return count === 1;
      });
    },
    /**
     * Saiu da lista de cortesia (P8): volta a um teste de 7 dias, sem bloquear na hora (sem apagar nada por engano). O
     * e-mail entra no histórico (P9): apagar e recriar a conta não dá um segundo teste (CodeRabbit PR #48).
     */
    async leaveCourtesy(userId: string, email: string, trialEndsAt: Date, now: Date): Promise<void> {
      await db.$transaction(async (tx) => {
        await lockProfile(tx, userId);
        if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return;
        await tx.trialHistory.createMany({ data: [{ emailHash: emailHash(email), usedAt: now }], skipDuplicates: true });
        await tx.subscription.updateMany({ where: { userId, status: 'courtesy' }, data: { status: 'trial', ...NO_DATES, trialEndsAt } });
      });
    },
    /**
     * Teste ou período pago que acabou vira `expired`, com o momento em que o acesso acabou (a carência conta daí).
     * Assinatura do cartão em vigor: só depois da tolerância de cobrança (sub-projeto 25), como no `effectivePlan`.
     * O status e o fim são conferidos na própria linha (sem CTE): se uma renovação segura a linha, o Postgres relê a
     * versão nova depois da trava e a conta renovada não expira (CodeRabbit PR #49).
     */
    expireDue(now: Date): Promise<{ userId: string; expiredAt: Date }[]> {
      return db.$queryRaw<{ userId: string; expiredAt: Date }[]>`
        UPDATE "subscriptions" s
        SET "status" = 'expired',
            "expired_at" = CASE WHEN s."status" = 'trial' THEN s."trial_ends_at" ELSE s."current_period_end" END
              + CASE WHEN s."payment_method" = 'card' AND s."provider_ref" IS NOT NULL AND s."canceled_at" IS NULL
                     THEN make_interval(days => ${BILLING_GRACE_DAYS}::int) ELSE interval '0' END,
            "plan" = NULL, "billing_cycle" = NULL, "updated_at" = now()
        WHERE ((s."status" = 'trial' AND s."trial_ends_at" IS NOT NULL) OR (s."status" = 'active' AND s."current_period_end" IS NOT NULL))
          AND CASE WHEN s."status" = 'trial' THEN s."trial_ends_at" ELSE s."current_period_end" END
              + CASE WHEN s."payment_method" = 'card' AND s."provider_ref" IS NOT NULL AND s."canceled_at" IS NULL
                     THEN make_interval(days => ${BILLING_GRACE_DAYS}::int) ELSE interval '0' END <= ${now}
        RETURNING s."user_id"::text AS "userId", s."expired_at" AS "expiredAt"`;
    },
    /**
     * Troca de plano agendada por uma renovação antecipada no Pix: acerta a linha depois da data guardada em
     * `pending_from` (o acesso já usa o plano novo desde a data, pelo `planNow`; CodeRabbit PR #49).
     */
    applyPixRenewals(now: Date): Promise<{ userId: string }[]> {
      return db.$queryRaw<{ userId: string }[]>`
        UPDATE "subscriptions"
        SET "plan" = "pending_plan", "pending_plan" = NULL, "pending_cycle" = NULL, "pending_from" = NULL, "updated_at" = now()
        WHERE "payment_method" = 'pix' AND "status" = 'active' AND "pending_plan" IS NOT NULL
          AND "pending_from" IS NOT NULL AND "pending_from" <= ${now}
        RETURNING "user_id"::text AS "userId"`;
    },
    /**
     * Exclusões que pararam depois da admissão (o caso que importa: passaram do Auth e pararam nos dados): a conta está
     * lembrada em `deleted_users`, o perfil ainda existe e ninguém é dono da tentativa (CodeRabbit PR #49). Qualquer
     * status, inclusive cortesia. Nunca tentadas primeiro, depois as que falharam há mais tempo.
     */
    async pendingDeletions(limit: number): Promise<string[]> {
      if (limit <= 0) return [];
      const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT p."id"::text AS "id" FROM "profiles" p JOIN "deleted_users" d ON d."id" = p."id"
        WHERE d."claimed_until" IS NULL OR d."claimed_until" < now()
        ORDER BY d."last_attempt_at" ASC NULLS FIRST, d."deleted_at" ASC LIMIT ${limit}`;
      return rows.map((r) => r.id);
    },
    /** Sub-projeto 26: a última tentativa de pagar a diferença do upgrade (para o resumo). */
    upgradeAttempt(userId: string): Promise<UpgradeAttempt | null> {
      return readUpgradeAttempt(db, userId);
    },
    /** Manda a conta para o fim da fila da rotina depois de uma falha (CodeRabbit PR #48). */
    async touch(userId: string): Promise<void> {
      await db.$executeRaw`UPDATE "subscriptions" SET "updated_at" = now() WHERE "user_id" = ${userId}::uuid`;
    },
    /** Releitura dentro da transação da exclusão: ainda sem plano e com os 30 dias vencidos antes de `cutoff`? */
    async stillExpiredBefore(tx: DbClient, userId: string, cutoff: Date): Promise<boolean> {
      const sub = await tx.subscription.findUnique({ where: { userId }, select: { status: true, expiredAt: true, createdAt: true } });
      if (sub?.status === 'expired') return sub.expiredAt !== null && sub.expiredAt < cutoff;
      return sub?.status === 'incomplete' && sub.createdAt < cutoff;
    },
    async expiredBefore(cutoff: Date, limit: number): Promise<string[]> {
      const rows = await db.subscription.findMany({
        // Pela última mudança: quem falhou foi para o fim da fila (`touch`), e o lote nunca trava nas mesmas contas.
        // `incomplete` criada há 30 dias também (sub-projeto 25, M5).
        where: { OR: [{ status: 'expired', expiredAt: { lt: cutoff } }, { status: 'incomplete', createdAt: { lt: cutoff } }] }, select: { userId: true }, orderBy: [{ updatedAt: 'asc' }, { userId: 'asc' }], take: limit,
      });
      return rows.map((r) => r.userId);
    },
    /** Prévia do upgrade (P7): só contagens. */
    async proDataCounts(userId: string): Promise<ProDataCountsDTO> {
      const [assets, debts, loans, transactions] = await Promise.all([
        db.asset.count({ where: { userId } }),
        db.debt.count({ where: { userId } }),
        db.loan.count({ where: { userId } }),
        db.transaction.count({ where: { userId } }),
      ]);
      return { assets, debts, loans, transactions };
    },
  };
}

export type SubscriptionsRepository = ReturnType<typeof createSubscriptionsRepository>;
