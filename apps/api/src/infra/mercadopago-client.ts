import { CYCLE_MONTHS, PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '@fincontrol/shared';

const BASE = 'https://api.mercadopago.com';
const PLAN_NAME: Record<PaidPlan, string> = { essential: 'Essencial', pro: 'Pro' };
const CYCLE_NAME: Record<BillingCycle, string> = { monthly: 'mensal', yearly: 'anual' };

/**
 * Motivo de recusa do cartão dentro de um 4xx: os `cc_rejected_*` da documentação e o `CC_VAL_433` ("Credit card
 * validation has failed"), da validação do cartão ao assinar. Pode vir no código ou só na mensagem. Token inválido,
 * back_url, credencial e o resto não são recusa do cartão.
 */
const CARD_REJECTION = /\b(cc_rejected_\w+|CC_VAL_433)\b/i;
/**
 * O `code` da recusa ao assinar, visto no sandbox (HTTP 400, com o CC_VAL_433 na mensagem) e fora da referência
 * oficial: vale sozinho, para a recusa não depender do texto. O erro do back_url veio sem `code`.
 */
const CARD_REJECTED_CODE = 'rejected';

type ErrorReason = { code: string | null; detail: string | null };
const isCardReason = ({ code, detail }: ErrorReason): boolean =>
  code === CARD_REJECTED_CODE || CARD_REJECTION.test(code ?? '') || CARD_REJECTION.test(detail ?? '');

/** Erro do Mercado Pago: o status, o código e um detalhe curto sem e-mails; nunca o corpo inteiro (ele pode ecoar dados do pagador). */
export class MercadoPagoError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly detail: string | null = null,
  ) {
    super(`Mercado Pago respondeu ${status}${code ? ` (${code})` : ''}`);
    this.name = 'MercadoPagoError';
  }

  /** 4xx: o Mercado Pago recusou o pedido (cartão, dados, configuração nossa); 5xx e rede: indisponível. */
  get refused(): boolean {
    return this.status >= 400 && this.status < 500;
  }

  /** Só a recusa do cartão: a pessoa resolve trocando o cartão ou conferindo os dados dele. */
  get cardRejected(): boolean {
    return this.refused && isCardReason(this);
  }
}

export type MpPreapproval = {
  id: string;
  status: string;
  externalReference: string | null;
  nextPaymentDate: Date | null;
  /** Primeira cobrança pedida ao criar, sem os milissegundos; sem data no pedido, a hora da criação (e só na leitura pelo id: a busca não a traz). */
  startDate: Date | null;
  amountCents: number | null;
  frequencyMonths: number | null;
};
export type MpAuthorizedPayment = {
  id: string;
  preapprovalId: string | null;
  status: string;
  paymentStatus: string | null;
  /** O valor desta cobrança (não o configurado hoje na assinatura). */
  amountCents?: number | null;
};
export type MpOrder = {
  id: string;
  status: string;
  statusDetail: string | null;
  externalReference: string | null;
  totalCents: number | null;
  qrCode: string | null;
  qrCodeBase64: string | null;
};

/** O que a busca de orders traz: sem o QR. */
export type MpOrderSummary = { id: string; status: string; externalReference: string | null; createdAt: Date };

export type CreatePreapprovalInput = {
  userId: string;
  plan: PaidPlan;
  cycle: BillingCycle;
  cardTokenId: string;
  payerEmail: string;
  /** Primeira cobrança: o fim do teste (M5). Nulo = cobra na hora. */
  startDate: Date | null;
  backUrl: string;
};
export type PreapprovalPatch = { status?: 'cancelled'; cardTokenId?: string; amountCents?: number; frequencyMonths?: 1 | 12 };
export type CreatePixOrderInput = {
  userId: string;
  plan: PaidPlan;
  payerEmail: string;
  payerFirstName?: string;
  idempotencyKey: string;
  /** Sub-projeto 26: outro valor (a diferença do upgrade) e outra referência; sem eles, o Pix anual do plano. */
  amountCents?: number;
  externalReference?: string;
};
/** Pagamento avulso no cartão (sub-projeto 26, U2): o token de uso único do Brick, nunca guardado. */
export type CreatePaymentInput = {
  amountCents: number;
  cardToken: string;
  paymentMethodId: string;
  payerEmail: string;
  externalReference: string;
  description: string;
  idempotencyKey: string;
};
export type MpPayment = { id: string; status: string; statusDetail: string | null; externalReference: string | null; amountCents: number | null };

export interface MercadoPagoClient {
  createPreapproval(input: CreatePreapprovalInput): Promise<MpPreapproval>;
  getPreapproval(id: string): Promise<MpPreapproval>;
  /**
   * Todas as assinaturas não canceladas, de TODAS as contas ou só as deste pagador: quem chama compara o
   * `externalReference`. O e-mail diferencia maiúsculas: tem de ser o mesmo texto da criação. Lança se não conseguir a
   * lista inteira.
   */
  listLivePreapprovals(payerEmail?: string): Promise<MpPreapproval[]>;
  updatePreapproval(id: string, patch: PreapprovalPatch): Promise<MpPreapproval>;
  getAuthorizedPayment(id: string): Promise<MpAuthorizedPayment>;
  /** Todas as cobranças de uma assinatura, aprovadas ou não. Lança se não conseguir a lista inteira. */
  listCharges(preapprovalId: string): Promise<MpAuthorizedPayment[]>;
  createPixOrder(input: CreatePixOrderInput): Promise<MpOrder>;
  createPayment(input: CreatePaymentInput): Promise<MpPayment>;
  getPayment(id: string): Promise<MpPayment>;
  getOrder(id: string): Promise<MpOrder>;
  /** Todas as orders neste estado criadas entre as duas datas (no máximo 30 dias). Lança se não conseguir a lista inteira. */
  listOrders(status: string, from: Date, to: Date): Promise<MpOrderSummary[]>;
  /** Só `created` e `action_required` podem ser canceladas; nos outros estados o Mercado Pago responde 409. */
  cancelOrder(id: string): Promise<MpOrder>;
}

/** A documentação usa as duas grafias. */
export const isCanceledStatus = (status: string): boolean => status === 'cancelled' || status === 'canceled';

const CALL_TIMEOUT_MS = 10_000;
/** A busca inteira, com todas as páginas: ela roda sob a trava da conta. */
const SEARCH_TIMEOUT_MS = 8_000;
const SEARCH_PAGE = 50;
/** A busca de cobranças recusa `limit=20` ou mais com 400 (sandbox, 2026-12-23); o padrão dela é 12. */
const CHARGES_PAGE = 10;
const LIVE_STATUSES = ['pending', 'authorized', 'paused'] as const;
/** Ainda cobra, ou pode voltar a cobrar: as que a busca lista. */
export const isLiveStatus = (status: string): boolean => (LIVE_STATUSES as readonly string[]).includes(status);

type Raw = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null);
const reais = (cents: number): number => Math.round(cents) / 100;
const reaisText = (cents: number): string => (Math.round(cents) / 100).toFixed(2);
const centsOf = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const SAFE_ID = /^[\w-]{1,64}$/;
const EMAIL = /[^\s'"@,;<>()]+@[^\s'"@,;<>()]+/g;
/** Trecho numérico, com ou sem separadores (. - / ( ) e espaço): 123.456.789-00, (11) 91234-5678, 4509 9535 6623 3704. */
const NUMBER_RUN = /\(?\d[\d.\-/() ]*\d/g;
/** CPF, telefone e cartão somam 11 dígitos ou mais; datas e valores curtos ficam. */
const maskLongNumbers = (s: string): string => s.replace(NUMBER_RUN, (run) => (run.replace(/\D/g, '').length >= 11 ? '[número]' : run));

/** Um texto do Mercado Pago pronto para o log: curto, sem e-mails nem números longos. */
export const maskForLog = (v: string | null): string | null => safeDetail(v);

/** Primeiro detalhe do erro, curto e sem e-mails nem números longos, para o log dizer qual campo o Mercado Pago recusou. */
function safeDetail(v: unknown): string | null {
  const raw = Array.isArray(v) ? v.find((d) => typeof d === 'string') : v;
  const s = text(raw);
  return s ? maskLongNumbers(s.replace(EMAIL, '[e-mail]')).slice(0, 200) : null;
}

/**
 * A de Orders responde `errors[]` com `code` e `details`; a de assinaturas (preapproval) responde
 * `{ message, error, status, cause }`, com `cause` em lista ou objeto e às vezes vazio. O `cause` é o mais específico,
 * mas o topo vale quando só ele traz a recusa do cartão (CodeRabbit PR #55). Tudo passa pelas máscaras.
 */
function errorOf(data: Raw): ErrorReason {
  const first = (key: string): Raw | undefined => {
    const v = data[key];
    if (Array.isArray(v)) return v.find((item): item is Raw => typeof item === 'object' && item !== null);
    return typeof v === 'object' && v !== null ? (v as Raw) : undefined;
  };
  const order = first('errors');
  if (order) return { code: safeDetail(order.code), detail: safeDetail(order.details) ?? safeDetail(order.message) };
  const cause = first('cause');
  const top: ErrorReason = { code: safeDetail(data.code) ?? safeDetail(data.error), detail: safeDetail(data.message) };
  const specific: ErrorReason = { code: safeDetail(cause?.code) ?? top.code, detail: safeDetail(cause?.description) ?? top.detail };
  return !isCardReason(specific) && isCardReason(top) ? top : specific;
}

/**
 * Um 2xx sem o id ou o status do recurso não é uma resposta válida: lança, para o aviso virar 500 e o Mercado Pago
 * reenviar, em vez de ser lido como "ainda não pago" e marcado como processado (CodeRabbit PR #49).
 */
function requireFields(r: Raw, what: string): Raw {
  if (Array.isArray(r) || text(r.id) === null || text(r.status) === null) throw new Error(`Mercado Pago respondeu ${what} sem os campos obrigatórios`);
  return r;
}

function toPreapproval(r: Raw): MpPreapproval {
  requireFields(r, 'a assinatura');
  const auto = (r.auto_recurring ?? {}) as Raw;
  const next = text(r.next_payment_date);
  const start = text(auto.start_date);
  return {
    id: text(r.id) ?? '',
    status: text(r.status) ?? 'unknown',
    externalReference: text(r.external_reference),
    nextPaymentDate: next ? new Date(next) : null,
    startDate: start ? new Date(start) : null,
    amountCents: centsOf(auto.transaction_amount),
    frequencyMonths: auto.frequency_type === 'months' && typeof auto.frequency === 'number' ? auto.frequency : null,
  };
}

function toCharge(r: Raw): MpAuthorizedPayment {
  requireFields(r, 'a cobrança');
  const payment = (r.payment ?? {}) as Raw;
  return {
    id: text(r.id) ?? '', preapprovalId: text(r.preapproval_id), status: text(r.status) ?? 'unknown', paymentStatus: text(payment.status),
    amountCents: centsOf(r.transaction_amount),
  };
}

function toPayment(r: Raw): MpPayment {
  requireFields(r, 'o pagamento');
  return {
    id: text(r.id) ?? '',
    status: text(r.status) ?? 'unknown',
    statusDetail: text(r.status_detail),
    externalReference: text(r.external_reference),
    amountCents: centsOf(r.transaction_amount),
  };
}

function toOrder(r: Raw): MpOrder {
  requireFields(r, 'a order');
  const payments = ((r.transactions as Raw | undefined)?.payments ?? []) as Raw[];
  const method = (payments[0]?.payment_method ?? {}) as Raw;
  return {
    id: text(r.id) ?? '',
    status: text(r.status) ?? 'unknown',
    statusDetail: text(r.status_detail),
    externalReference: text(r.external_reference),
    totalCents: centsOf(r.total_amount),
    qrCode: text(method.qr_code),
    qrCodeBase64: text(method.qr_code_base64),
  };
}

/** Cliente do Mercado Pago (sub-projeto 25) com `fetch` injetável: os testes não usam rede. */
export function createMercadoPagoClient(opts: { accessToken: string; fetchFn?: typeof fetch }): MercadoPagoClient {
  const fetchFn = opts.fetchFn ?? fetch;

  async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = CALL_TIMEOUT_MS): Promise<Raw> {
    const res = await fetchFn(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${opts.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Bem abaixo dos 22 s que o Mercado Pago espera pela resposta do aviso.
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = (await res.json().catch(() => undefined)) as Raw | undefined;
    // Corpo ilegível só é tolerado ao montar o erro; num 2xx, lança (o aviso vira 500 e o Mercado Pago reenvia).
    if (res.ok && (parsed === undefined || parsed === null || typeof parsed !== 'object')) throw new Error('Mercado Pago respondeu um corpo ilegível');
    const data = parsed ?? {};
    if (!res.ok) {
      const { code, detail } = errorOf(data);
      throw new MercadoPagoError(res.status, code, detail);
    }
    return data;
  }

  const id = (value: string): string => {
    if (!SAFE_ID.test(value)) throw new Error('id inválido do Mercado Pago');
    return value;
  };

  /**
   * Uma busca inteira, página por página, avançando pelo que chegou. Uma lista menor que o total, ou um total que muda
   * entre as páginas (a lista andou e um item pode ter sido pulado), é erro.
   */
  async function searchAll<T extends { id: string }>(path: string, pageSize: number, deadline: number, read: (r: Raw) => T, what: string): Promise<T[]> {
    const seen = new Map<string, T>();
    let expected: number | null = null;
    for (let offset = 0; ; ) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`Mercado Pago: a busca de ${what} passou do tempo`);
      const page = await call('GET', `${path}&limit=${pageSize}&offset=${offset}`, undefined, {}, left);
      const total = (page.paging as Raw | undefined)?.total;
      const results = page.results;
      if (typeof total !== 'number' || !Array.isArray(results)) throw new Error(`Mercado Pago respondeu uma busca de ${what} incompleta`);
      if (expected !== null && total !== expected) throw new Error(`Mercado Pago: a busca de ${what} mudou durante a leitura`);
      expected = total;
      for (const raw of results as Raw[]) {
        const item = read(raw);
        seen.set(item.id, item);
      }
      offset += results.length;
      if (offset < total && results.length > 0) continue;
      if (seen.size < total) throw new Error(`Mercado Pago respondeu uma busca de ${what} incompleta`);
      return [...seen.values()];
    }
  }

  return {
    async createPreapproval(input) {
      const auto: Raw = {
        frequency: CYCLE_MONTHS[input.cycle],
        frequency_type: 'months',
        transaction_amount: reais(PLAN_PRICES_CENTS[input.plan][input.cycle]),
        currency_id: 'BRL',
      };
      if (input.startDate) auto.start_date = input.startDate.toISOString();
      return toPreapproval(
        await call('POST', '/preapproval', {
          reason: `FinControl ${PLAN_NAME[input.plan]} ${CYCLE_NAME[input.cycle]}`,
          external_reference: input.userId,
          payer_email: input.payerEmail,
          card_token_id: input.cardTokenId,
          back_url: input.backUrl,
          status: 'authorized',
          auto_recurring: auto,
        }),
      );
    },
    async getPreapproval(preapprovalId) {
      return toPreapproval(await call('GET', `/preapproval/${id(preapprovalId)}`));
    },
    /**
     * Conferido no sandbox em 2026-12-23: a busca ignora o filtro `external_reference` (um id inventado devolve tudo) e
     * aceita um status por vez (a lista com vírgula, que a documentação descreve, devolve zero). Por isso, uma busca por
     * status, com todas as páginas: "não achei" por engano criaria uma segunda assinatura. Em sequência, na ordem em que
     * uma assinatura costuma mudar de status, para a que muda no meio ainda ser vista. O filtro `payer_email` funciona,
     * mas diferencia maiúsculas (o mesmo e-mail em maiúsculas devolve zero, sem erro).
     */
    async listLivePreapprovals(payerEmail) {
      const deadline = Date.now() + SEARCH_TIMEOUT_MS;
      const live = new Map<string, MpPreapproval>();
      for (const status of LIVE_STATUSES) {
        const path = `/preapproval/search?status=${status}${payerEmail ? `&payer_email=${encodeURIComponent(payerEmail)}` : ''}`;
        for (const pre of await searchAll(path, SEARCH_PAGE, deadline, toPreapproval, 'assinaturas')) live.set(pre.id, pre);
      }
      return [...live.values()].filter((p) => !isCanceledStatus(p.status));
    },
    async updatePreapproval(preapprovalId, patch) {
      const body: Raw = {};
      if (patch.status) body.status = patch.status;
      if (patch.cardTokenId) body.card_token_id = patch.cardTokenId;
      if (patch.amountCents !== undefined) {
        body.auto_recurring = {
          transaction_amount: reais(patch.amountCents),
          currency_id: 'BRL',
          ...(patch.frequencyMonths ? { frequency: patch.frequencyMonths, frequency_type: 'months' } : {}),
        };
      }
      return toPreapproval(await call('PUT', `/preapproval/${id(preapprovalId)}`, body));
    },
    async getAuthorizedPayment(paymentId) {
      return toCharge(await call('GET', `/authorized_payments/${id(paymentId)}`));
    },
    async listCharges(preapprovalId) {
      return searchAll(`/authorized_payments/search?preapproval_id=${id(preapprovalId)}`, CHARGES_PAGE, Date.now() + SEARCH_TIMEOUT_MS, toCharge, 'cobranças');
    },
    async createPixOrder(input) {
      const amount = reaisText(input.amountCents ?? PLAN_PRICES_CENTS[input.plan].yearly);
      return toOrder(
        await call(
          'POST',
          '/v1/orders',
          {
            type: 'online',
            processing_mode: 'automatic',
            total_amount: amount,
            // A API de Orders só aceita letras, números, `-` e `_` (até 64).
            external_reference: input.externalReference ?? `pix_${input.userId}_${input.plan}`,
            payer: { email: input.payerEmail, ...(input.payerFirstName ? { first_name: input.payerFirstName } : {}) },
            transactions: { payments: [{ amount, payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
          },
          { 'X-Idempotency-Key': input.idempotencyKey },
        ),
      );
    },
    async createPayment(input) {
      return toPayment(
        await call(
          'POST',
          '/v1/payments',
          {
            transaction_amount: reais(input.amountCents),
            token: input.cardToken,
            installments: 1,
            payment_method_id: input.paymentMethodId,
            payer: { email: input.payerEmail },
            external_reference: input.externalReference,
            description: input.description,
          },
          { 'X-Idempotency-Key': input.idempotencyKey },
        ),
      );
    },
    async getPayment(paymentId) {
      return toPayment(await call('GET', `/v1/payments/${id(paymentId)}`));
    },
    async getOrder(orderId) {
      return toOrder(await call('GET', `/v1/orders/${id(orderId)}`));
    },
    /**
     * Conferido no sandbox em 2026-12-24: pagina por `page` e `page_size` (`limit` e `offset` são ignorados sem erro, e
     * voltaria sempre a primeira página), e os totais vêm em texto. Se o total muda entre as páginas, as orders andam de
     * uma página para outra e uma pode ficar de fora: a lista é recusada.
     */
    async listOrders(status, from, to) {
      const found = new Map<string, MpOrderSummary>();
      const query = `begin_date=${encodeURIComponent(from.toISOString())}&end_date=${encodeURIComponent(to.toISOString())}&status=${encodeURIComponent(status)}`;
      let expected: number | null = null;
      for (let page = 1; ; page++) {
        const res = await call('GET', `/v1/orders?${query}&page=${page}&page_size=${SEARCH_PAGE}`);
        const total = Number(text((res.paging as Raw | undefined)?.total) ?? Number.NaN);
        if (!Number.isInteger(total) || !Array.isArray(res.data)) throw new Error('Mercado Pago respondeu uma busca de orders incompleta');
        if (expected !== null && total !== expected) throw new Error('a lista de orders do Mercado Pago mudou durante a leitura: rode de novo');
        expected = total;
        for (const raw of res.data as Raw[]) {
          const { id: orderId, status: now, externalReference } = toOrder(raw);
          const createdAt = new Date(text(raw.created_date) ?? Number.NaN);
          if (Number.isNaN(createdAt.getTime())) throw new Error('Mercado Pago respondeu uma order sem a data de criação');
          found.set(orderId, { id: orderId, status: now, externalReference, createdAt });
        }
        if (found.size >= total) return [...found.values()];
        if (res.data.length < SEARCH_PAGE) throw new Error('Mercado Pago respondeu uma busca de orders incompleta');
      }
    },
    async cancelOrder(orderId) {
      // Sem corpo; a chave é a própria order, para uma repetição não virar outro pedido.
      return toOrder(await call('POST', `/v1/orders/${id(orderId)}/cancel`, undefined, { 'X-Idempotency-Key': `cancel-${orderId}` }));
    },
  };
}
