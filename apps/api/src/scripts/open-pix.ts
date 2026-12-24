/**
 * Orders do Pix anual abertas que nenhuma conta aponta (criadas antes do `pix-open`): para rodar no lançamento. Uso:
 *   npm run billing:open-pix -w @fincontrol/api -- [--confirm <impressão>]
 * Sem `--confirm` (ou com `--dry-run`), só imprime a lista e o que faria com cada uma; nada é gravado nem cancelado.
 * Lê DATABASE_URL, DATABASE_CA_CERT e MP_ACCESS_TOKEN do `apps/api/.env.settle` (fora do git).
 */
import { createLogger } from '../infra/logger';
import { createMercadoPagoClient } from '../infra/mercadopago-client';
import { createPrisma } from '../infra/prisma';
import { createBillingRepository } from '../modules/billing/billing.repository';
import { createOpenPixSettlement, parseOpenPixArgs } from '../modules/billing/open-pix-settlement';

async function main(): Promise<number> {
  const args = parseOpenPixArgs(process.argv.slice(2));
  const { DATABASE_URL, DATABASE_CA_CERT, MP_ACCESS_TOKEN } = process.env;
  if (!DATABASE_URL || !MP_ACCESS_TOKEN) throw new Error('faltam DATABASE_URL e MP_ACCESS_TOKEN no .env.settle');
  const db = createPrisma(DATABASE_URL, DATABASE_CA_CERT);
  try {
    const settlement = createOpenPixSettlement({
      repo: createBillingRepository(db), mp: createMercadoPagoClient({ accessToken: MP_ACCESS_TOKEN }), clock: () => new Date(), logger: createLogger('info'),
    });
    const report = await settlement.run(args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!args.confirm && report.orders.some((o) => o.action === 'link' || o.action === 'cancel')) {
      process.stdout.write(`\nNada foi gravado. Para gravar, rode de novo com: --confirm ${report.fingerprint}\n`);
    }
    return report.reason || report.failed > 0 ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

// Só o código de saída, sem `process.exit()`: num pipe, ele cortaria o relatório que ainda está sendo escrito.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Erro: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  },
);
