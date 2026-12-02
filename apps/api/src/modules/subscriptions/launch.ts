import { trialEndFrom } from '../../domain/plans';
import type { Db, DbClient } from '../../infra/prisma';

export type LaunchResult = { created: number; courtesy: number; trialsStarted: number; graceRestarted: number };

const DRY_RUN = Symbol('dry-run');

/**
 * Passo do lançamento (P12), rodado pelo sub-projeto D antes de ligar BILLING_ENFORCED, tudo numa transação:
 * 1. cria a linha `trial` (data nula) de quem não tem, menos a demo;
 * 2. marca a cortesia (P8) de quem está na lista, mesmo sem ter entrado depois da migration;
 * 3. dá 7 dias a partir do lançamento a todo `trial` com data nula ou já vencida;
 * 4. quem já estava `expired` (P9 com a chave desligada) tem a carência de 30 dias contada do lançamento, para a
 *    rotina não apagar no primeiro dia uma conta que nunca viu o bloqueio.
 */
export async function prepareLaunch(db: Db, opts: { now: Date; courtesyUserIds: readonly string[]; dryRun?: boolean }): Promise<LaunchResult> {
  const run = async (tx: DbClient): Promise<LaunchResult> => {
    const created = await tx.$executeRaw`
      INSERT INTO "subscriptions" ("user_id", "status", "trial_ends_at", "updated_at")
      SELECT p."id", 'trial', NULL, now() FROM "profiles" p
      WHERE p."is_demo" = false
      ON CONFLICT ("user_id") DO NOTHING`;
    const courtesy =
      opts.courtesyUserIds.length === 0
        ? 0
        : (
            await tx.subscription.updateMany({
              where: { userId: { in: [...opts.courtesyUserIds] }, status: { not: 'courtesy' } },
              data: { status: 'courtesy', plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null },
            })
          ).count;
    const trialsStarted = (
      await tx.subscription.updateMany({
        where: { status: 'trial', OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: opts.now } }] },
        data: { trialEndsAt: trialEndFrom(opts.now) },
      })
    ).count;
    const graceRestarted = (
      await tx.subscription.updateMany({ where: { status: 'expired', expiredAt: { lt: opts.now } }, data: { expiredAt: opts.now } })
    ).count;
    return { created, courtesy, trialsStarted, graceRestarted };
  };

  if (!opts.dryRun) return db.$transaction(run);
  let result: LaunchResult | undefined;
  try {
    await db.$transaction(async (tx) => {
      result = await run(tx);
      throw DRY_RUN; // desfaz tudo
    });
  } catch (err) {
    if (err !== DRY_RUN) throw err;
  }
  return result!;
}
