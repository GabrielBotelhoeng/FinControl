import { createHash } from 'node:crypto';
import type { PaidPlan } from '@fincontrol/shared';
import type { Logger } from '../../infra/logger';
import { isCanceledStatus, type MercadoPagoClient, type MpOrderSummary } from '../../infra/mercadopago-client';
import type { AccountOps, BillingRepository } from './billing.repository';

/**
 * `link`: vira o `pix-open` da conta; `cancel`: sai no Mercado Pago; `unknown`: a conta não é deste banco, só avisa;
 * `deleting`: a exclusão da conta ainda não terminou e pode voltar atrás, não mexe.
 */
type Action = 'link' | 'cancel' | 'unknown' | 'deleting';
/** `paid`: paga no meio (o aviso aplica); `closed`: já encerrada lá; `changed`: a conta mudou no meio, rodar de novo. */
type Result = 'linked' | 'canceled' | 'paid' | 'closed' | 'changed' | 'failed';
export type OpenPixReport = {
  done: boolean;
  /** Impressão digital da lista: o `--confirm` precisa ser igual, senão algo mudou e nada é feito. */
  fingerprint: string;
  reason: string | null;
  /** As que ficaram sem solução: rodar de novo e, se continuarem, conferir no painel. */
  failed: number;
  orders: { orderId: string; userId: string; status: string; createdAt: string; action: Action; result: Result | null }[];
};

const PIX_REF = /^pix_([0-9a-f-]{36})_(essential|pro)$/i;
/** Os estados em que a order ainda pode ser paga. */
const OPEN_STATUSES = ['created', 'processing', 'action_required'] as const;
/** O QR vale 30 minutos: depois disso ninguém mais o vê na tela. */
const PIX_VALID_MS = 30 * 60_000;
/** A busca de orders aceita no máximo 30 dias. */
const WINDOW_MS = 30 * 24 * 3_600_000 - 60_000;

/**
 * Lançamento (PR #71, item 5): as orders do Pix anual abertas que nenhuma conta aponta (`pix-open`), criadas antes de
 * ele existir. A mais nova de cada conta, se ainda vale, vira o `pix-open`; as outras são canceladas, para ninguém pagar
 * duas vezes. Sem `confirm`, só relata. O Pix da diferença do upgrade tem registro próprio e fica de fora.
 */
export function createOpenPixSettlement(deps: { repo: BillingRepository; mp: MercadoPagoClient; clock: () => Date; logger: Logger }) {
  type Found = MpOrderSummary & { userId: string; plan: PaidPlan };

  async function openOrders(): Promise<Found[]> {
    const to = deps.clock();
    const from = new Date(to.getTime() - WINDOW_MS);
    // Por id: uma order que muda de estado entre as buscas aparece uma vez só.
    const found = new Map<string, Found>();
    for (const status of OPEN_STATUSES) {
      for (const order of await deps.mp.listOrders(status, from, to)) {
        const ref = PIX_REF.exec(order.externalReference ?? '');
        if (ref) found.set(order.id, { ...order, userId: ref[1]!.toLowerCase(), plan: ref[2]!.toLowerCase() as PaidPlan });
      }
    }
    return [...found.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  /** O que fazer com a order, lido sob a trava da conta. Nulo = já é o `pix-open` dela, ou já foi tratada. */
  async function decide(ops: AccountOps, order: Found, newest: boolean): Promise<Action | null> {
    if (!(await ops.read())) return 'unknown';
    const open = await ops.openPix();
    if (open?.orderId === order.id || (await ops.pixState(order.id))) return null;
    return !open && newest && deps.clock().getTime() - order.createdAt.getTime() < PIX_VALID_MS ? 'link' : 'cancel';
  }

  /** A conta saiu de `withAccount` como excluída: terminada, ninguém pode receber este Pix; provisória, não mexe. */
  const ofDeleted = async (userId: string): Promise<Action> => ((await deps.repo.hasProfile(userId)) ? 'deleting' : 'cancel');

  async function cancel(orderId: string): Promise<Result> {
    // Recusado ou sem resposta: vale o estado relido.
    const order = await deps.mp.cancelOrder(orderId).catch(() => deps.mp.getOrder(orderId));
    if (order.status === 'processed') return 'paid';
    if (isCanceledStatus(order.status)) return 'canceled';
    return (OPEN_STATUSES as readonly string[]).includes(order.status) ? 'failed' : 'closed';
  }

  async function settle(order: Found, planned: Action, newest: boolean): Promise<Result> {
    const now = await deps.mp.getOrder(order.id);
    if (now.status === 'processed') return 'paid';
    if (!(OPEN_STATUSES as readonly string[]).includes(now.status)) return 'closed';
    // Decide de novo sob a trava: a pessoa pode ter gerado outro Pix, ou excluído a conta, depois do relatório.
    const again = await deps.repo.withAccount(order.userId, async (ops) => {
      const action = await decide(ops, order, newest);
      if (action === 'link' && planned === 'link') await ops.startPix(order.id, order.plan, order.createdAt);
      return { action };
    });
    if ((again ? again.action : await ofDeleted(order.userId)) !== planned) return 'changed';
    // Fora da trava: nenhuma conta aponta para ela, e só este comando a ligaria.
    return planned === 'link' ? 'linked' : cancel(order.id);
  }

  async function run(input: { confirm: string | null }): Promise<OpenPixReport> {
    const orders = await openOrders();
    // A lista vem da mais velha para a mais nova: a última de cada conta fica.
    const newest = new Map(orders.map((o) => [o.userId, o.id]));
    const isNewest = (o: Found) => newest.get(o.userId) === o.id;
    const plan: { order: Found; action: Action }[] = [];
    for (const order of orders) {
      const read = await deps.repo.withAccount(order.userId, async (ops) => ({ action: await decide(ops, order, isNewest(order)) }));
      const action = read ? read.action : await ofDeleted(order.userId);
      if (action) plan.push({ order, action });
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(plan.map(({ order, action }) => [order.id, action]))).digest('hex').slice(0, 16);
    const report: OpenPixReport = {
      done: false, fingerprint, reason: null, failed: 0,
      orders: plan.map(({ order, action }) => ({ orderId: order.id, userId: order.userId, status: order.status, createdAt: order.createdAt.toISOString(), action, result: null })),
    };
    if (!input.confirm) return report;
    if (input.confirm !== fingerprint) return { ...report, reason: 'a lista mudou desde o relatório: rode de novo sem --confirm e confira' };
    for (const [i, { order, action }] of plan.entries()) {
      if (action === 'unknown' || action === 'deleting') continue;
      const line = report.orders[i]!;
      // Uma falha não para as outras.
      line.result = await settle(order, action, isNewest(order)).catch((err: unknown) => {
        deps.logger.error({ orderId: order.id, err: err instanceof Error ? err.message : String(err) }, 'falha ao acertar a order Pix aberta');
        return 'failed' as const;
      });
      if (line.result === 'failed' || line.result === 'changed') report.failed += 1;
      deps.logger.info({ orderId: order.id, userId: order.userId, action, result: line.result }, 'acerto de order Pix aberta');
    }
    return { ...report, done: true };
  }

  return {
    /** Um por vez: dois juntos leriam a mesma lista e disputariam as mesmas orders. */
    async run(input: { confirm: string | null }): Promise<OpenPixReport> {
      const locked = await deps.repo.withOpenPixLock(() => run(input));
      return locked?.value ?? { done: false, fingerprint: '', reason: 'outro billing:open-pix está rodando: espere ele terminar', failed: 0, orders: [] };
    },
  };
}

/** Argumentos do `billing:open-pix`. `--dry-run` (ou a falta de `--confirm`) nunca grava. */
export function parseOpenPixArgs(argv: string[]): { confirm: string | null } {
  let confirm: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') continue;
    if (argv[i] !== '--confirm') throw new Error(`argumento desconhecido: ${argv[i]} (use --confirm <impressão> ou --dry-run)`);
    confirm = argv[++i] ?? null;
    if (!confirm || confirm.startsWith('--')) throw new Error('informe a impressão digital do relatório depois de --confirm');
  }
  return { confirm: argv.includes('--dry-run') ? null : confirm };
}
