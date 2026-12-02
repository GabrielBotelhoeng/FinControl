/**
 * Lançamento das assinaturas (sub-projeto 24, P12). SÓ RODA NO SUB-PROJETO D, com aprovação do usuário, antes de ligar
 * BILLING_ENFORCED em produção. Sem `--apply`, só mostra o que faria (dry-run).
 *
 *   cd apps/api && node --env-file=../../.secrets/api.production.env --import tsx scripts/launch-billing.ts [--apply]
 */
import { loadConfig } from '../src/config/env';
import { createPrisma } from '../src/infra/prisma';
import { prepareLaunch } from '../src/modules/subscriptions/launch';

const apply = process.argv.includes('--apply');
const config = loadConfig();
const db = createPrisma(config.DATABASE_URL, config.DATABASE_CA_CERT);
try {
  // A cortesia sai do Supabase Auth (o perfil não guarda e-mail); só os ids saem daqui, nunca os e-mails.
  const courtesy =
    config.COURTESY_EMAILS.length === 0
      ? []
      : await db.$queryRaw<{ id: string }[]>`SELECT "id"::text AS id FROM auth.users WHERE lower(btrim("email")) = ANY(${config.COURTESY_EMAILS})`;
  const result = await prepareLaunch(db, { now: new Date(), courtesyUserIds: courtesy.map((r) => r.id), dryRun: !apply });
  console.log(JSON.stringify({ applied: apply, courtesyFound: courtesy.length, ...result }));
} finally {
  await db.$disconnect();
}
