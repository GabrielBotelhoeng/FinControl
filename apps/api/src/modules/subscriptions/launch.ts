import { trialEndFrom } from '../../domain/plans';
import type { Db, DbClient } from '../../infra/prisma';

export type LaunchResult = { created: number; courtesy: number; trialsStarted: number; graceRestarted: number };

const DRY_RUN = Symbol('dry-run');

/** Data, hora e fuso explícito (`Z` ou `±HH:MM`): o horário do lançamento não pode depender do fuso da máquina. */
const LAUNCH_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** O dia e a hora digitados existem? `new Date` aceitaria 2027-02-30 e iria para 2 de março (CodeRabbit PR #48). */
function existsAsTyped(m: RegExpMatchArray): boolean {
  const [year, month, day, hour, minute, second = '0', offsetHour = '0', offsetMinute = '0'] = m.slice(1);
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, mo - 1, d));
  const sameDay = date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return sameDay && Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60 && Number(offsetHour) < 24 && Number(offsetMinute) < 60;
}

/**
 * Argumentos do comando de lançamento. No `--apply`, o horário vem de `--launch-at` (ISO) e é obrigatório: rodar de novo
 * dias depois, com o mesmo horário, não muda nada (CodeRabbit PR #48). Sem `--apply` (dry-run), o padrão é agora.
 */
export function parseLaunchArgs(argv: readonly string[], now: Date): { apply: boolean; launchAt: Date } {
  const apply = argv.includes('--apply');
  const raw = argv.find((a) => a.startsWith('--launch-at='))?.slice('--launch-at='.length);
  if (raw === undefined) {
    if (apply) throw new Error('Informe --launch-at=<data e hora ISO> junto com --apply (o mesmo horário em todas as rodadas).');
    return { apply, launchAt: now };
  }
  const match = raw.match(LAUNCH_AT);
  if (!match) throw new Error(`--launch-at precisa de data, hora e fuso explícito (ex.: 2027-01-10T12:00:00-03:00): ${raw}`);
  const launchAt = new Date(raw);
  if (!existsAsTyped(match) || Number.isNaN(launchAt.getTime())) throw new Error(`--launch-at com data ou hora que não existe: ${raw}`);
  return { apply, launchAt };
}

/**
 * Passo do lançamento (P12), rodado pelo sub-projeto D antes de ligar BILLING_ENFORCED, tudo numa transação:
 * 1. cria a linha `trial` (data nula) de quem não tem, menos a demo;
 * 2. marca a cortesia (P8) de quem está na lista, mesmo sem ter entrado depois da migration;
 * 3. dá 7 dias a partir do lançamento a todo `trial` com data nula ou vencida até o lançamento;
 * 4. quem já estava `expired` (P9 com a chave desligada) tem a carência de 30 dias contada do lançamento, para a
 *    rotina não apagar no primeiro dia uma conta que nunca viu o bloqueio.
 */
export async function prepareLaunch(db: Db, opts: { launchAt: Date; courtesyUserIds: readonly string[]; dryRun?: boolean }): Promise<LaunchResult> {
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
        where: { status: 'trial', OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: opts.launchAt } }] },
        data: { trialEndsAt: trialEndFrom(opts.launchAt) },
      })
    ).count;
    const graceRestarted = (
      await tx.subscription.updateMany({ where: { status: 'expired', expiredAt: { lt: opts.launchAt } }, data: { expiredAt: opts.launchAt } })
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
