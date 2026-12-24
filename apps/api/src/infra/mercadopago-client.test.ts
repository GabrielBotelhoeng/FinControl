import { describe, expect, it, vi } from 'vitest';
import { createMercadoPagoClient, isCanceledStatus, MercadoPagoError } from './mercadopago-client';

type Call = { url: string; init: RequestInit };
function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const json = (c: Call) => JSON.parse(String(c.init.body)) as Record<string, unknown>;

describe('cliente do Mercado Pago (sub-projeto 25)', () => {
  it('cria a assinatura autorizada com start_date, valor em reais e external_reference', async () => {
    const f = fakeFetch(201, {
      id: 'pre_1', status: 'authorized', external_reference: 'u1', next_payment_date: '2026-12-09T15:00:00.000-03:00',
      auto_recurring: { transaction_amount: 19.99, frequency: 1, frequency_type: 'months', start_date: '2026-12-09T14:00:00.000-04:00' },
    });
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn });
    const pre = await mp.createPreapproval({
      userId: 'u1', plan: 'pro', cycle: 'monthly', cardTokenId: 'tok', payerEmail: 'a@b.com', startDate: new Date('2026-12-09T18:00:00Z'), backUrl: 'https://app/perfil',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/preapproval');
    expect(f.calls[0]!.init.method).toBe('POST');
    expect((f.calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer APP_USR-x');
    expect(json(f.calls[0]!)).toEqual({
      reason: 'FinControl Pro mensal', external_reference: 'u1', payer_email: 'a@b.com', card_token_id: 'tok', back_url: 'https://app/perfil', status: 'authorized',
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: 19.99, currency_id: 'BRL', start_date: '2026-12-09T18:00:00.000Z' },
    });
    expect(pre).toEqual({ id: 'pre_1', status: 'authorized', externalReference: 'u1', nextPaymentDate: new Date('2026-12-09T18:00:00.000Z'), startDate: new Date('2026-12-09T18:00:00.000Z'), amountCents: 1999, frequencyMonths: 1 });
  });

  it('sem teste (volta de quem já usou), não manda start_date', async () => {
    const f = fakeFetch(201, { id: 'pre_2', status: 'authorized', auto_recurring: {} });
    await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPreapproval({
      userId: 'u1', plan: 'essential', cycle: 'yearly', cardTokenId: 't', payerEmail: 'a@b.com', startDate: null, backUrl: 'https://app/perfil',
    });
    const auto = json(f.calls[0]!).auto_recurring as Record<string, unknown>;
    expect(auto.start_date).toBeUndefined();
    expect(auto.frequency).toBe(12);
    expect(auto.transaction_amount).toBe(109.9);
  });

  it('PUT com cancelamento, cartão novo, valor e frequência', async () => {
    const f = fakeFetch(200, { id: 'pre_1', status: 'cancelled', auto_recurring: {} });
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn });
    await mp.updatePreapproval('pre_1', { status: 'cancelled' });
    await mp.updatePreapproval('pre_1', { cardTokenId: 'tok2' });
    await mp.updatePreapproval('pre_1', { amountCents: 19990, frequencyMonths: 12 });
    expect(f.calls.map((c) => [c.url, c.init.method])).toEqual([
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
    ]);
    expect(json(f.calls[0]!)).toEqual({ status: 'cancelled' });
    expect(json(f.calls[1]!)).toEqual({ card_token_id: 'tok2' });
    expect(json(f.calls[2]!)).toEqual({ auto_recurring: { transaction_amount: 199.9, currency_id: 'BRL', frequency: 12, frequency_type: 'months' } });
  });

  describe('assinaturas vivas (a busca do Mercado Pago ignora o external_reference)', () => {
    const item = (n: number, status = 'authorized') => ({ id: `pre_${n}`, status, external_reference: `u${n}`, auto_recurring: { transaction_amount: 19.99, frequency: 1, frequency_type: 'months' } });
    /**
     * Como o Mercado Pago no sandbox (2026-12-23): um status por busca; com vírgula, 200 e total 0. Aqui, 10 por página,
     * qualquer que seja o `limit`. `missing`: itens que o total conta e a lista não traz.
     */
    function paged(items: ReturnType<typeof item>[], missing = 0) {
      const urls: URL[] = [];
      const fn = (async (url: string | URL | Request) => {
        const u = new URL(String(url));
        urls.push(u);
        const offset = Number(u.searchParams.get('offset'));
        const match = items.filter((x) => x.status === u.searchParams.get('status'));
        const total = match.length + (match.length ? missing : 0);
        return new Response(JSON.stringify({ paging: { offset, limit: 10, total }, results: match.slice(offset, offset + 10) }), { status: 200 });
      }) as unknown as typeof fetch;
      return { mp: createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fn }), urls };
    }

    it('busca um status por vez (o Mercado Pago não entende a lista com vírgula), em todas as páginas, e junta', async () => {
      const { mp, urls } = paged([...Array.from({ length: 12 }, (_, n) => item(n)), item(12, 'cancelled'), item(13, 'pending'), item(14, 'paused')]);
      const live = await mp.listLivePreapprovals();
      expect(live.map((p) => p.externalReference).sort()).toEqual([...Array.from({ length: 12 }, (_, n) => `u${n}`), 'u13', 'u14'].sort());
      expect(live.find((p) => p.id === 'pre_0')).toMatchObject({ amountCents: 1999, frequencyMonths: 1 });
      expect(urls.map((u) => [u.searchParams.get('status'), u.searchParams.get('offset')])).toEqual([['pending', '0'], ['authorized', '0'], ['authorized', '10'], ['paused', '0']]);
      expect(urls.every((u) => u.pathname === '/preapproval/search')).toBe(true);
    });

    it('lista incompleta ou sem o total é erro, nunca "não achei"', async () => {
      await expect(paged([item(1)], 4).mp.listLivePreapprovals()).rejects.toThrow(/incompleta/);
      const f = fakeFetch(200, { results: [] });
      await expect(createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).listLivePreapprovals()).rejects.toThrow(/incompleta/);
    });
  });

  describe('listLivePreapprovals, revisão do PR #69', () => {
    const page = (total: number, ids: number[]) => ({ paging: { total }, results: ids.map((n) => ({ id: `pre_${n}`, status: 'authorized', external_reference: `u${n}` })) });
    const answering = (authorized: object[]) => {
      const urls: URL[] = [];
      const fetchFn = (async (url: string | URL | Request) => {
        const u = new URL(String(url));
        urls.push(u);
        const body = u.searchParams.get('status') === 'authorized' ? authorized.shift() : { paging: { total: 0 }, results: [] };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as unknown as typeof fetch;
      return { mp: createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn }), urls };
    };

    it('o total muda entre as páginas: erro, porque uma viva pode ter sido pulada', async () => {
      // A primeira página traz 0 a 49 de 51; uma delas é cancelada, a 50 escorrega para a posição 49 e a página 2 vem vazia.
      const { mp } = answering([page(51, Array.from({ length: 50 }, (_, n) => n)), page(50, [])]);
      await expect(mp.listLivePreapprovals()).rejects.toThrow(/mudou/);
    });

    it('com o e-mail do pagador, a busca filtra por ele; sem, traz todas', async () => {
      const one = answering([page(1, [1])]);
      await one.mp.listLivePreapprovals('ana+teste@fincontrol.dev');
      expect(one.urls.map((u) => u.searchParams.get('payer_email'))).toEqual(Array(3).fill('ana+teste@fincontrol.dev'));
      const all = answering([page(1, [1])]);
      await all.mp.listLivePreapprovals();
      expect(all.urls.some((u) => u.searchParams.has('payer_email'))).toBe(false);
    });
  });

  it('lista as cobranças de uma assinatura, em todas as páginas; lista incompleta é erro', async () => {
    const charge = (n: number) => ({ id: n, preapproval_id: 'pre_1', status: 'processed', transaction_amount: 19.99, payment: { id: n, status: 'approved' } });
    const pages = (total: number) => {
      const urls: URL[] = [];
      const fetchFn = (async (url: string | URL | Request) => {
        const u = new URL(String(url));
        urls.push(u);
        const offset = Number(u.searchParams.get('offset'));
        return new Response(JSON.stringify({ paging: { total }, results: [charge(1), charge(2), charge(3)].slice(offset, offset + 2) }), { status: 200 });
      }) as unknown as typeof fetch;
      return { mp: createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn }), urls };
    };
    const ok = pages(3);
    const charges = await ok.mp.listCharges('pre_1');
    expect(charges.map((c) => c.id)).toEqual(['1', '2', '3']);
    expect(charges[0]).toEqual({ id: '1', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
    // Com `limit=20` ou mais, esta busca responde 400 (sandbox, 2026-12-23).
    expect(ok.urls.every((u) => Number(u.searchParams.get('limit')) <= 12)).toBe(true);
    expect(ok.urls.every((u) => u.pathname === '/authorized_payments/search' && u.searchParams.get('preapproval_id') === 'pre_1')).toBe(true);
    await expect(pages(4).mp.listCharges('pre_1')).rejects.toThrow(/incompleta/);
  });

  it('listOrders lê todas as páginas por `page` e `page_size`, e recusa uma lista incompleta', async () => {
    const from = new Date('2026-12-01T00:00:00Z');
    const to = new Date('2026-12-24T00:00:00Z');
    const order = (n: number) => ({ id: `ORD${n}`, status: 'action_required', external_reference: 'pix_u1_pro', created_date: '2026-12-23T19:50:43.239Z' });
    // Como o sandbox respondeu em 2026-12-24: os totais vêm em texto, e `limit`/`offset` são ignorados sem erro.
    const pages = (total: string) => {
      const urls: URL[] = [];
      const fn = (async (url: string) => {
        const u = new URL(url);
        urls.push(u);
        const page = Number(u.searchParams.get('page'));
        const size = Number(u.searchParams.get('page_size'));
        const all = Array.from({ length: 60 }, (_, i) => order(i));
        return new Response(JSON.stringify({ data: all.slice((page - 1) * size, page * size), paging: { total } }), { status: 200 });
      }) as unknown as typeof fetch;
      return { urls, mp: createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fn }) };
    };
    const ok = pages('60');
    const found = await ok.mp.listOrders('action_required', from, to);
    expect(found).toHaveLength(60);
    expect(found[0]).toEqual({ id: 'ORD0', status: 'action_required', externalReference: 'pix_u1_pro', createdAt: new Date('2026-12-23T19:50:43.239Z') });
    expect(ok.urls.map((u) => u.searchParams.get('page'))).toEqual(['1', '2']);
    expect(Object.fromEntries(ok.urls[0]!.searchParams)).toMatchObject({ begin_date: from.toISOString(), end_date: to.toISOString(), status: 'action_required' });
    await expect(pages('61').mp.listOrders('action_required', from, to)).rejects.toThrow(/incompleta/);
  });

  it('listOrders recusa a lista cujo total muda entre as páginas: uma order pode ter ficado de fora', async () => {
    const order = (n: number) => ({ id: `ORD${n}`, status: 'created', external_reference: 'pix_u1_pro', created_date: '2026-12-23T19:50:43.239Z' });
    // Uma da primeira página saiu da lista: a 50 passou para a página já lida, e a segunda traz da 51 em diante.
    const fn = (async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      const data = page === 1 ? Array.from({ length: 50 }, (_, i) => order(i)) : Array.from({ length: 9 }, (_, i) => order(51 + i));
      return new Response(JSON.stringify({ data, paging: { total: page === 1 ? '60' : '59' } }), { status: 200 });
    }) as unknown as typeof fetch;
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fn });
    await expect(mp.listOrders('created', new Date('2026-12-01T00:00:00Z'), new Date('2026-12-24T00:00:00Z'))).rejects.toThrow(/mudou/);
  });

  it('order do Pix com idempotência, valor em texto e o QR code', async () => {
    const f = fakeFetch(201, {
      id: 'ORD01ABC', status: 'action_required', status_detail: 'waiting_transfer', external_reference: 'pix_u1_pro', total_amount: '199.90',
      transactions: { payments: [{ payment_method: { id: 'pix', qr_code: '000201...', qr_code_base64: 'iVBOR' } }] },
    });
    const order = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPixOrder({
      userId: 'u1', plan: 'pro', payerEmail: 'a@b.com', payerFirstName: 'APRO', idempotencyKey: 'k-1',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/v1/orders');
    expect((f.calls[0]!.init.headers as Record<string, string>)['X-Idempotency-Key']).toBe('k-1');
    expect(json(f.calls[0]!)).toEqual({
      type: 'online', processing_mode: 'automatic', total_amount: '199.90', external_reference: 'pix_u1_pro',
      payer: { email: 'a@b.com', first_name: 'APRO' },
      transactions: { payments: [{ amount: '199.90', payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
    });
    expect(order).toEqual({ id: 'ORD01ABC', status: 'action_required', statusDetail: 'waiting_transfer', externalReference: 'pix_u1_pro', totalCents: 19990, qrCode: '000201...', qrCodeBase64: 'iVBOR' });
  });

  it('cancela a order do Pix: POST sem corpo, com a chave de idempotência que a API exige', async () => {
    const f = fakeFetch(200, { id: 'ORD01ABC', status: 'canceled', status_detail: 'canceled_transaction' });
    const order = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).cancelOrder('ORD01ABC');
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/v1/orders/ORD01ABC/cancel');
    expect(f.calls[0]!.init.method).toBe('POST');
    expect(f.calls[0]!.init.body).toBeUndefined();
    expect((f.calls[0]!.init.headers as Record<string, string>)['X-Idempotency-Key']).toBe('cancel-ORD01ABC');
    expect(order).toMatchObject({ status: 'canceled', statusDetail: 'canceled_transaction' });
  });

  it('lê a cobrança da assinatura', async () => {
    const f = fakeFetch(200, { id: 77, preapproval_id: 'pre_1', status: 'processed', payment: { id: 555, status: 'approved' } });
    expect(await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getAuthorizedPayment('77')).toEqual({
      id: '77', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved', amountCents: null,
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/authorized_payments/77');
  });

  it('erro vira MercadoPagoError com o status e o código, sem o corpo', async () => {
    const f = fakeFetch(400, { message: 'Card token invalid', status: 400, cause: [{ code: '3034', description: 'x' }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getPreapproval('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MercadoPagoError);
    expect(err).toMatchObject({ status: 400, code: '3034', refused: true });
    expect((err as Error).message).not.toContain('Card token');
  });

  it('erro da API de assinaturas (preapproval) traz o código e o detalhe, com as máscaras', async () => {
    const f = fakeFetch(400, {
      message: 'Card rejected for payer test_user_123@testuser.com, document 123.456.789-00',
      error: 'bad_request',
      status: 400,
      cause: [{ code: 'cc_rejected_other_reason', description: 'OTHE: card 4509 9535 6623 3704 rejected for test_user_123@testuser.com' }],
    });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn })
      .createPreapproval({ userId: 'u1', plan: 'pro', cycle: 'monthly', cardTokenId: 'tok', payerEmail: 'a@b.com', startDate: null, backUrl: 'https://app/perfil' })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'cc_rejected_other_reason', detail: 'OTHE: card [número] rejected for [e-mail]', refused: true });
  });

  it('erro de assinatura sem cause usa error e message, com as máscaras', async () => {
    const f = fakeFetch(400, { message: 'Card rejected for test_user_123@testuser.com, document 123.456.789-00', error: 'bad_request', status: 400, cause: [] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getPreapproval('x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'bad_request', detail: 'Card rejected for [e-mail], document [número]' });
  });

  it.each([
    ['motivo de recusa no cause', 400, { message: 'x', cause: [{ code: 'cc_rejected_insufficient_amount', description: 'y' }] }, true],
    ['motivo de recusa só na mensagem', 400, { message: 'cc_rejected_high_risk', status: 400 }, true],
    ['validação do cartão recusada na assinatura', 401, { message: 'CC_VAL_433 Credit card validation has failed', status: 401 }, true],
    ['recusa do sandbox: code rejected com CC_VAL_433', 400, { code: 'rejected', message: 'CC_VAL_433 Credit card validation has failed', status: 400 }, true],
    ['code rejected com outro texto', 400, { code: 'rejected', message: 'The card could not be validated', status: 400 }, true],
    ['"rejected" só no meio da mensagem', 400, { message: 'Request rejected: invalid start_date', status: 400 }, false],
    ['fora do ar com code rejected', 503, { code: 'rejected' }, false],
    ['back_url recusado', 400, { message: 'Invalid value for back_url, must be a valid URL', status: 400 }, false],
    ['credencial inválida', 401, { message: 'invalid access token', error: 'unauthorized', status: 401, cause: [] }, false],
    ['token de cartão desconhecido', 400, { message: 'Card Token not found', cause: [{ code: 2006, description: 'Card Token not found' }] }, false],
    ['fora do ar citando um motivo', 500, { message: 'cc_rejected_other_reason' }, false],
    // Formato misto: o motivo do cartão no topo e um cause que fala de outra coisa (CodeRabbit PR #55).
    ['misto: code rejected no topo e cause sem motivo de cartão', 400, { code: 'rejected', message: 'x', cause: [{ code: 2006, description: 'Card Token not found' }] }, true],
    ['misto: CC_VAL_433 na mensagem do topo e cause sem motivo de cartão', 400, { message: 'CC_VAL_433 Credit card validation has failed', error: 'bad_request', cause: { code: '3034', description: 'x' } }, true],
    ['misto: motivo no cause e topo genérico', 400, { code: 'bad_request', message: 'x', cause: [{ code: 'cc_rejected_high_risk', description: 'y' }] }, true],
    ['misto: nem o topo nem o cause falam do cartão', 400, { code: 'bad_request', message: 'Request rejected', cause: [{ code: 2006, description: 'Card Token not found' }] }, false],
    ['misto: fora do ar com code rejected no topo', 503, { code: 'rejected', cause: [{ code: 2006, description: 'x' }] }, false],
  ])('cardRejected separa a recusa do cartão dos outros erros: %s', async (_name, status, body, expected) => {
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fakeFetch(status, body).fn }).getPreapproval('x').catch((e: unknown) => e);
    expect((err as MercadoPagoError).cardRejected).toBe(expected);
  });

  it('formato misto: o log fica com o motivo do cartão que veio no topo, com as máscaras', async () => {
    const f = fakeFetch(400, { code: 'rejected', message: 'CC_VAL_433 Credit card validation has failed for a@b.com', cause: [{ code: 2006, description: 'outro' }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getPreapproval('x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'rejected', detail: 'CC_VAL_433 Credit card validation has failed for [e-mail]' });
  });

  it('erro da API de Orders traz o código e o detalhe, sem e-mail', async () => {
    const f = fakeFetch(400, { errors: [{ code: 'invalid_properties', message: 'x', details: ['payer.email a@b.com is invalid'] }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('ORD1').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'invalid_properties', detail: 'payer.email [e-mail] is invalid', refused: true });
  });

  it('o detalhe do erro troca números de 11 dígitos ou mais (CPF, telefone, cartão) por [número]', async () => {
    const f = fakeFetch(400, { errors: [{ code: 'property_value', details: ['payer.identification 12345678901 and card 4111111111111111, code 1234567890'] }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('ORD1').catch((e: unknown) => e);
    expect((err as MercadoPagoError).detail).toBe('payer.identification [número] and card [número], code 1234567890');
  });

  it.each([
    ['cpf 123.456.789-00 invalid', 'cpf [número] invalid'],
    ['phone (11) 91234-5678 invalid', 'phone [número] invalid'],
    ['card 4509 9535 6623 3704 invalid', 'card [número] invalid'],
    ['date 2026-12-03 invalid, amount 199.90', 'date 2026-12-03 invalid, amount 199.90'],
  ])('números formatados com 11 dígitos ou mais viram [número]: %s', async (detail, expected) => {
    const f = fakeFetch(400, { errors: [{ code: 'property_value', details: [detail] }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('ORD1').catch((e: unknown) => e);
    expect((err as MercadoPagoError).detail).toBe(expected);
  });

  it('a referência do Pix só usa letras, números, - e _ (regra da API de Orders)', async () => {
    const f = fakeFetch(201, { id: 'ORD1', status: 'action_required' });
    const userId = '0b6f2c1e-9d3a-4c1b-8e2f-123456789abc';
    await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPixOrder({ userId, plan: 'essential', payerEmail: 'a@b.com', idempotencyKey: 'k' });
    expect(json(f.calls[0]!).external_reference).toMatch(/^[\w-]{1,64}$/);
  });

  it('resposta 2xx com corpo ilegível lança (o aviso vira 500 e o Mercado Pago reenvia)', async () => {
    const fn = vi.fn(async () => new Response('<html>oops</html>', { status: 200 }));
    await expect(createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fn as unknown as typeof fetch }).getOrder('ORD1')).rejects.toThrow(/ilegível/);
  });

  it.each([
    ['getOrder', {}],
    ['getOrder', []],
    ['getOrder', { id: 'ORD1' }],
    ['getPreapproval', {}],
    ['getPreapproval', { id: 'pre_1' }],
    ['getAuthorizedPayment', { id: 77 }],
  ] as const)('2xx sem os campos obrigatórios lança (%s com %j), para o aviso voltar (CodeRabbit PR #49)', async (op, body) => {
    const f = fakeFetch(200, body);
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn });
    await expect(mp[op]('x1')).rejects.toThrow(/sem os campos/);
  });

  it('order válida ainda não paga continua aceita', async () => {
    const f = fakeFetch(200, { id: 'ORD1', status: 'action_required' });
    expect(await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('ORD1')).toMatchObject({ id: 'ORD1', status: 'action_required' });
  });

  it('pagamento avulso no cartão (sub-projeto 26): valor em reais, 1 parcela, token e bandeira do Brick, idempotência', async () => {
    const f = fakeFetch(201, { id: 123456789, status: 'approved', status_detail: 'accredited', external_reference: 'upg_u1', transaction_amount: 44.88 });
    const pay = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPayment({
      amountCents: 4488, cardToken: 'tok', paymentMethodId: 'visa', payerEmail: 'a@b.com', externalReference: 'upg_u1', description: 'FinControl: upgrade para o Pro anual', idempotencyKey: 'k1',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/v1/payments');
    expect(json(f.calls[0]!)).toEqual({
      transaction_amount: 44.88, token: 'tok', installments: 1, payment_method_id: 'visa', payer: { email: 'a@b.com' },
      external_reference: 'upg_u1', description: 'FinControl: upgrade para o Pro anual',
    });
    expect((f.calls[0]!.init.headers as Record<string, string>)['X-Idempotency-Key']).toBe('k1');
    expect(pay).toEqual({ id: '123456789', status: 'approved', statusDetail: 'accredited', externalReference: 'upg_u1', amountCents: 4488 });
  });

  it('lê o pagamento avulso e exige id e status', async () => {
    const f = fakeFetch(200, { id: 55, status: 'rejected', status_detail: 'cc_rejected_other_reason', external_reference: 'upg_u1', transaction_amount: 7.4 });
    expect(await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getPayment('55')).toMatchObject({ id: '55', status: 'rejected', amountCents: 740 });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/v1/payments/55');
    await expect(createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: fakeFetch(200, {}).fn }).getPayment('55')).rejects.toThrow(/sem os campos/);
  });

  it('Pix com valor e referência próprios (a diferença do upgrade)', async () => {
    const f = fakeFetch(201, { id: 'ORD9', status: 'action_required' });
    await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPixOrder({
      userId: 'u1', plan: 'pro', payerEmail: 'a@b.com', idempotencyKey: 'k', amountCents: 4488, externalReference: 'upg_u1',
    });
    expect(json(f.calls[0]!)).toMatchObject({ total_amount: '44.88', external_reference: 'upg_u1', transactions: { payments: [{ amount: '44.88' }] } });
  });

  it('ids com caracteres estranhos não viram caminho na URL', async () => {
    const f = fakeFetch(200, {});
    await expect(createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('../v1/payments')).rejects.toThrow(/id inválido/);
    expect(f.calls).toHaveLength(0);
  });

  it('as duas grafias do cancelamento', () => {
    expect(isCanceledStatus('cancelled')).toBe(true);
    expect(isCanceledStatus('canceled')).toBe(true);
    expect(isCanceledStatus('authorized')).toBe(false);
  });
});
