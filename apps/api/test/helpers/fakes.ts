import { createHmac } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS } from '@fincontrol/shared';
import { AuthRefusedError, type AuthAdmin, type AuthUser } from '../../src/infra/auth-admin';
import { MercadoPagoError, type MercadoPagoClient, type MpAuthorizedPayment, type MpOrder, type MpPayment, type MpPreapproval } from '../../src/infra/mercadopago-client';

export function fakeAuthAdmin(): AuthAdmin & { deleted: string[]; failNext: boolean; refuseNext: boolean; users: AuthUser[]; failList: boolean } {
  const deleted: string[] = [];
  /** Os logins que o Auth lista (SP29). */
  const users: AuthUser[] = [];
  const fake = {
    deleted,
    users,
    /** A listagem de logins falha. */
    failList: false,
    async listUsers(page: number, perPage: number) {
      if (fake.failList) throw new Error('Supabase Auth indisponível');
      return users.slice((page - 1) * perPage, page * perPage);
    },
    async getUser(userId: string) {
      return users.find((u) => u.id === userId) ?? null;
    },
    /** A próxima exclusão no Auth falha (uma vez) com resultado desconhecido, como uma queda ou timeout do Supabase. */
    failNext: false,
    /** A próxima exclusão no Auth é recusada com clareza (uma vez), como a chave inválida do E-010 (401). */
    refuseNext: false,
    async deleteUser(userId: string) {
      if (fake.refuseNext) {
        fake.refuseNext = false;
        throw new AuthRefusedError(401, 'Falha ao excluir usuário no Auth: Invalid API key');
      }
      if (fake.failNext) {
        fake.failNext = false;
        throw new Error('Supabase Auth indisponível');
      }
      deleted.push(userId);
    },
  };
  return fake;
}

export const WEBHOOK_SECRET = 'segredo-de-teste-123456';

/**
 * Mercado Pago em memória (sub-projeto 25). `refuseCard()` e `goDown()` fazem a próxima chamada falhar uma vez
 * (cartão recusado = 400; fora do ar = 503). Os testes mexem em `preapprovals`, `authorized` e `orders` para simular
 * o que aconteceria lá.
 */
export function fakeMercadoPago() {
  let seq = 0;
  const preapprovals = new Map<string, MpPreapproval>();
  const authorized = new Map<string, MpAuthorizedPayment>();
  const orders = new Map<string, MpOrder>();
  const payments = new Map<string, MpPayment>();
  /** Como o próximo pagamento avulso no cartão sai (sub-projeto 26). */
  let nextPaymentStatus: 'approved' | 'rejected' | 'in_process' = 'approved';
  const calls: { op: string; args: unknown[] }[] = [];
  let failNext: MercadoPagoError | null = null;
  /** A próxima `updatePreapproval` aplica a mudança na hora e só responde depois de `ms` (rede lenta). */
  let slowNext = 0;
  /** A próxima assinatura é criada, mas a resposta se perde (tempo esgotado). `hidden`: quantas buscas ainda não a veem (a busca real se atualiza com atraso). */
  let loseNext: { hidden: number } | null = null;
  const hidden = new Map<string, number>();
  /** Canceladas que a busca ainda mostra como vivas. */
  const stale = new Set<string>();
  let searchDown = false;
  let searches = 0;

  function step(op: string, args: unknown[]) {
    calls.push({ op, args });
    const err = failNext;
    failNext = null;
    if (err) throw err;
  }
  function found<T>(map: Map<string, T>, id: string): T {
    const value = map.get(id);
    if (!value) throw new MercadoPagoError(404, null);
    return value;
  }

  const client: MercadoPagoClient = {
    async createPreapproval(input) {
      step('createPreapproval', [input]);
      const p: MpPreapproval = {
        id: `pre_${++seq}`, status: 'authorized', externalReference: input.userId, nextPaymentDate: input.startDate,
        amountCents: PLAN_PRICES_CENTS[input.plan][input.cycle], frequencyMonths: CYCLE_MONTHS[input.cycle],
      };
      preapprovals.set(p.id, p);
      const lost = loseNext;
      loseNext = null;
      if (lost) {
        hidden.set(p.id, lost.hidden);
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return { ...p };
    },
    // Fora de `calls` e do `failNext`: os testes antigos contam as outras chamadas. Devolve as de TODAS as contas.
    async listLivePreapprovals() {
      searches += 1;
      if (searchDown) throw new MercadoPagoError(503, null);
      const live = [...preapprovals.values()].filter((p) => (p.status !== 'cancelled' || stale.has(p.id)) && !hidden.get(p.id)).map((p) => ({ ...p, status: stale.has(p.id) ? 'authorized' : p.status }));
      for (const [id, n] of hidden) hidden.set(id, Math.max(0, n - 1));
      return live;
    },
    async getPreapproval(id) {
      step('getPreapproval', [id]);
      return { ...found(preapprovals, id) };
    },
    async updatePreapproval(id, patch) {
      step('updatePreapproval', [id, patch]);
      const p = found(preapprovals, id);
      if (patch.status) p.status = patch.status;
      if (patch.amountCents !== undefined) p.amountCents = patch.amountCents;
      if (patch.frequencyMonths) p.frequencyMonths = patch.frequencyMonths;
      const wait = slowNext;
      slowNext = 0;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return { ...p };
    },
    async getAuthorizedPayment(id) {
      step('getAuthorizedPayment', [id]);
      return { ...found(authorized, id) };
    },
    async createPixOrder(input) {
      step('createPixOrder', [input]);
      const o: MpOrder = {
        id: `ORD${++seq}`, status: 'action_required', statusDetail: 'waiting_transfer', externalReference: input.externalReference ?? `pix_${input.userId}_${input.plan}`,
        totalCents: input.amountCents ?? PLAN_PRICES_CENTS[input.plan].yearly, qrCode: '00020126580014br.gov.bcb.pix', qrCodeBase64: 'iVBORw0KGgo=',
      };
      orders.set(o.id, o);
      return { ...o };
    },
    async getOrder(id) {
      step('getOrder', [id]);
      return { ...found(orders, id) };
    },
    async createPayment(input) {
      step('createPayment', [input]);
      const status = nextPaymentStatus;
      nextPaymentStatus = 'approved';
      const p: MpPayment = {
        id: String(900000 + ++seq), status, statusDetail: status === 'rejected' ? 'cc_rejected_other_reason' : null,
        externalReference: input.externalReference, amountCents: input.amountCents,
      };
      payments.set(p.id, p);
      return { ...p };
    },
    async getPayment(id) {
      step('getPayment', [id]);
      return { ...found(payments, id) };
    },
  };

  return {
    client,
    preapprovals,
    authorized,
    orders,
    payments,
    calls,
    /** O próximo pagamento avulso sai recusado ou pendente (uma vez). */
    nextPayment(status: 'rejected' | 'in_process') {
      nextPaymentStatus = status;
    },
    refuseCard() {
      failNext = new MercadoPagoError(400, 'cc_rejected_other_reason');
    },
    /** A próxima chamada falha com este erro (uma vez). */
    failWith(error: MercadoPagoError) {
      failNext = error;
    },
    goDown() {
      failNext = new MercadoPagoError(503, null);
    },
    loseCreateResponse(opts: { hidden?: number } = {}) {
      loseNext = { hidden: opts.hidden ?? 0 };
    },
    keepInSearch(id: string) {
      stale.add(id);
    },
    setSearchDown(down: boolean) {
      searchDown = down;
    },
    searches: () => searches,
    slowUpdate(ms: number) {
      slowNext = ms;
    },
  };
}

/** Cabeçalhos de um aviso assinado como o Mercado Pago assina (`ts` em segundos). */
export function signWebhook(dataId: string, opts: { now: Date; requestId?: string; secret?: string }) {
  const ts = String(Math.floor(opts.now.getTime() / 1000));
  const requestId = opts.requestId ?? `req-${dataId}`;
  const v1 = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId };
}
