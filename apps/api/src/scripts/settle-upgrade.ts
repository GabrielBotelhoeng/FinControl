/**
 * Acerto manual de um upgrade RETIDO (sub-projeto 26). Uso (veja o HANDOFF):
 *   npm run billing:settle-upgrade -w @fincontrol/api -- --user <id> --apply|--refund-release|--fix-price [--confirm <impressão>]
 * Sem `--confirm` (ou com `--dry-run`), só imprime o relatório e a impressão digital do estado; nada é gravado.
 * Se algo falhar depois de mexer no Mercado Pago, sai com "ESTADO INCONSISTENTE: rode --dry-run" (nada é desfeito sozinho).
 * Lê DATABASE_URL, DATABASE_CA_CERT e MP_ACCESS_TOKEN do `apps/api/.env.settle` (fora do git).
 */
import { createLogger } from '../infra/logger';
import { createMercadoPagoClient } from '../infra/mercadopago-client';
import { createPrisma } from '../infra/prisma';
import { createBillingRepository } from '../modules/billing/billing.repository';
import { createUpgradeSettlement, parseSettleArgs } from '../modules/billing/upgrade-settlement';

async function main(): Promise<number> {
  const args = parseSettleArgs(process.argv.slice(2));
  const { DATABASE_URL, DATABASE_CA_CERT, MP_ACCESS_TOKEN } = process.env;
  if (!DATABASE_URL || !MP_ACCESS_TOKEN) throw new Error('faltam DATABASE_URL e MP_ACCESS_TOKEN no .env.settle');
  const db = createPrisma(DATABASE_URL, DATABASE_CA_CERT);
  try {
    const settlement = createUpgradeSettlement({
      repo: createBillingRepository(db), mp: createMercadoPagoClient({ accessToken: MP_ACCESS_TOKEN }), clock: () => new Date(), logger: createLogger('info'),
    });
    const report = await settlement.run(args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!args.confirm && report.verdict === 'ready') {
      process.stdout.write(`\nNada foi gravado. Para gravar, rode de novo com: --confirm ${report.fingerprint}\n`);
    }
    return report.verdict === 'ready' ? 0 : 1;
  } finally {
    await db.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`Erro: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  },
);
