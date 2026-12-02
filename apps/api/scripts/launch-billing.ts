/**
 * Lançamento das assinaturas (sub-projeto 24, P12). SÓ RODA NO SUB-PROJETO D, com aprovação do usuário, antes de ligar
 * BILLING_ENFORCED em produção. Sem `--apply`, só mostra o que faria (dry-run). O `--launch-at` é o horário do lançamento,
 * obrigatório no `--apply` e o mesmo em todas as rodadas.
 *
 *   cd apps/api && node --env-file=../../.secrets/api.production.env --import tsx scripts/launch-billing.ts \n *     --launch-at=2027-01-10T12:00:00-03:00 [--apply]
 */
import { loadConfig } from '../src/config/env';
import { createPrisma } from '../src/infra/prisma';
import { parseLaunchArgs, prepareLaunch } from '../src/modules/subscriptions/launch';

const { apply, launchAt } = parseLaunchArgs(process.argv.slice(2), new Date());
const config = loadConfig();
const db = createPrisma(config.DATABASE_URL, config.DATABASE_CA_CERT);
try {
  // A cortesia sai do Supabase Auth (o perfil não guarda e-mail); só os ids saem daqui, nunca os e-mails.
  const courtesy =
    config.COURTESY_EMAILS.length === 0
      ? []
      : await db.$queryRaw<{ id: string }[]>`SELECT "id"::text AS id FROM auth.users WHERE lower(btrim("email")) = ANY(${config.COURTESY_EMAILS})`;
  const result = await prepareLaunch(db, { launchAt, courtesyUserIds: courtesy.map((r) => r.id), dryRun: !apply });
  console.log(JSON.stringify({ applied: apply, launchAt: launchAt.toISOString(), courtesyFound: courtesy.length, ...result }));
} finally {
  await db.$disconnect();
}
