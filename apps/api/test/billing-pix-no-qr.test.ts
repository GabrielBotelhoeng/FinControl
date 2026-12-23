import { yearlyUpgradeQuote } from '@fincontrol/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import type { Logger } from '../src/infra/logger';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const END = new Date(FIXED_NOW.getTime() + 182 * DAY_MS);
const YEAR_LATER = new Date('2027-11-11T15:00:00Z');
const UNAVAILABLE = 'O pagamento está indisponível agora. Tente de novo em alguns minutos.';
/** A order assíncrona do Mercado Pago: nasce em processamento, ainda sem o QR. */
const NO_QR = { status: 'processing', statusDetail: 'in_process', qrCode: null, qrCodeBase64: null };
const WITH_QR = { status: 'action_required', statusDetail: 'waiting_transfer', qrCode: '000201qr', qrCodeBase64: 'iVBORw0KGgo=' };
const WAITING_NO_QR = { status: 'action_required', statusDetail: 'waiting_transfer' };
const PAID = { status: 'processed', statusDetail: 'accredited' };

type Line = { level: string; data: Record<string, unknown>; msg: string };

function setup() {
  const mp = fakeMercadoPago();
  const lines: Line[] = [];
  const at = (level: string) => (data: Record<string, unknown>, msg: string) => void lines.push({ level, data, msg });
  const logger = { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') } as unknown as Logger;
  const { app, deps } = buildTestApp({ config, mercadoPago: mp.client });
  // O log das requisições (pino-http) precisa do logger de verdade; só os níveis usados pela cobrança são espiados.
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(deps.logger, level).mockImplementation(logger[level] as never);
  const post = (path: string, auth: Record<string, string>, body: object) => request(app).post(`/api/v1/billing/${path}`).set(auth).send(body);
  const notify = (orderId: string, eventId: string) =>
    request(app)
      .post(`/api/v1/billing/webhook?data.id=${orderId}&type=order`)
      .set(signWebhook(orderId, { now: FIXED_NOW }))
      .send({ id: eventId, type: 'order', data: { id: orderId } });
  const ops = () => mp.calls.map((c) => c.op);
  return { app, mp, lines, post, notify, ops };
}
type Ctx = ReturnType<typeof setup>;

async function freshUser(app: Ctx['app'], email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  return user;
}

async function essentialYearly(app: Ctx['app'], email: string) {
  const user = await freshUser(app, email);
  await testDb.subscription.update({
    where: { userId: user.id },
    data: { status: 'active', plan: 'essential', billingCycle: 'yearly', currentPeriodEnd: END, paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
  });
  return user;
}

describe('Pix anual: a order nasce sem o QR code', () => {
  beforeEach(resetDb);

  it('o QR aparece numa consulta seguinte: devolve o QR, sem cancelar nada', async () => {
    const { app, mp, post, ops } = setup();
    const user = await freshUser(app, 'qrdepois@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [{}, WITH_QR]);
    const res = await post('pix', user.auth, { plan: 'pro' }).expect(200);
    expect(res.body).toEqual({ orderId: 'ORD1', qrCode: '000201qr', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: new Date(FIXED_NOW.getTime() + 30 * 60_000).toISOString() });
    expect(ops()).toEqual(['createPixOrder', 'getOrder', 'getOrder']);
  });

  it('uma consulta que falha não encerra a espera', async () => {
    const { app, mp, post } = setup();
    const user = await freshUser(app, 'consultafalha@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [WITH_QR]);
    const getOrder = mp.client.getOrder;
    vi.spyOn(mp.client, 'getOrder').mockRejectedValueOnce(new MercadoPagoError(503, null)).mockImplementation(getOrder);
    expect((await post('pix', user.auth, { plan: 'pro' }).expect(200)).body).toMatchObject({ qrCode: '000201qr' });
  });

  it('já paga (o caso do QA): não é 503; o plano é aplicado na hora, e o aviso depois não soma outro ano', async () => {
    const { app, mp, post, notify, ops } = setup();
    const user = await freshUser(app, 'japago@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [PAID]);
    const res = await post('pix', user.auth, { plan: 'pro' }).expect(200);
    expect(res.body).toEqual({ status: 'approved', attemptId: 'ORD1' });
    expect(ops()).not.toContain('cancelOrder');
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'yearly', paymentMethod: 'pix', providerRef: 'ORD1', currentPeriodEnd: YEAR_LATER });
    await notify('ORD1', 'ev1').expect(200);
    expect(await row(user.id)).toMatchObject({ currentPeriodEnd: YEAR_LATER });
  });

  it('o aviso chega e aplica durante a espera: a resposta é aprovado, com um ano só', async () => {
    const { app, mp, post, notify } = setup();
    const user = await freshUser(app, 'avisoantes@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [PAID]);
    const getOrder = mp.client.getOrder;
    vi.spyOn(mp.client, 'getOrder').mockImplementationOnce(async (id) => {
      const paid = await getOrder(id);
      await notify(id, 'ev-meio').expect(200);
      return paid;
    }).mockImplementation(getOrder);
    expect((await post('pix', user.auth, { plan: 'pro' }).expect(200)).body).toMatchObject({ status: 'approved' });
    expect(await row(user.id)).toMatchObject({ currentPeriodEnd: YEAR_LATER });
  });

  it('paga, mas o plano não pôde ser aplicado agora: 202 processando, e o aviso aplica depois', async () => {
    const { app, mp, post, notify } = setup();
    const user = await freshUser(app, 'aplicadepois@fincontrol.dev');
    // Um cartão expirado com a recorrência viva: o Pix pago a cancela antes de tomar o lugar, e o cancelamento falha.
    await post('subscribe', user.auth, { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' }).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    mp.nextPixOrder(NO_QR, [PAID]);
    vi.spyOn(mp.client, 'updatePreapproval').mockRejectedValueOnce(new MercadoPagoError(503, null));
    const res = await post('pix', user.auth, { plan: 'pro' }).expect(202);
    expect(res.body).toEqual({ status: 'pending', attemptId: expect.any(String) });
    expect(await row(user.id)).toMatchObject({ status: 'expired' });
    await notify(res.body.attemptId, 'ev2').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', paymentMethod: 'pix' });
  });

  it('sem QR e sem pagamento: cancela a order e só então responde 503, com o status no log', async () => {
    const { app, mp, post, ops, lines } = setup();
    const user = await freshUser(app, 'semqr@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [{ ...WAITING_NO_QR, statusDetail: 'waiting_transfer comprador@exemplo.com' }]);
    const res = await post('pix', user.auth, { plan: 'pro' }).expect(503);
    expect(res.body.detail).toBe(UNAVAILABLE);
    expect(ops().at(-1)).toBe('cancelOrder');
    expect(mp.orders.get('ORD1')).toMatchObject({ status: 'canceled' });
    expect(await row(user.id)).toMatchObject({ status: 'incomplete' });
    const pix = lines.filter((l) => l.data.orderId === 'ORD1');
    expect(pix[0]).toMatchObject({ level: 'warn', data: { status: 'processing', statusDetail: 'in_process', hasQrCode: false, hasQrCodeBase64: false } });
    expect(pix.at(-1)).toMatchObject({ level: 'error', data: { status: 'action_required', statusDetail: 'waiting_transfer [e-mail]', canceled: true } });
  });

  it('paga bem na hora de cancelar: o 409 leva a uma última consulta, e o pagamento vale', async () => {
    const { app, mp, post } = setup();
    const user = await freshUser(app, 'pagounahora@fincontrol.dev');
    mp.nextPixOrder({ ...NO_QR, ...WAITING_NO_QR });
    const cancelOrder = mp.client.cancelOrder;
    vi.spyOn(mp.client, 'cancelOrder').mockImplementation(async (id) => {
      Object.assign(mp.orders.get(id)!, PAID);
      return cancelOrder(id);
    });
    expect((await post('pix', user.auth, { plan: 'essential' }).expect(200)).body).toEqual({ status: 'approved', attemptId: 'ORD1' });
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'essential' });
  });

  it('o cancelamento é recusado e a order segue em processamento: 503, e o log pede a conferência no painel', async () => {
    const { app, mp, post, lines } = setup();
    const user = await freshUser(app, 'presa@fincontrol.dev');
    mp.nextPixOrder(NO_QR);
    await post('pix', user.auth, { plan: 'pro' }).expect(503);
    expect(lines.filter((l) => l.data.orderId === 'ORD1').at(-1)).toMatchObject({ level: 'error', data: { status: 'processing', canceled: false }, msg: expect.stringContaining('painel') });
  });

  it('a order falhou no Mercado Pago: 503 sem tentar cancelar', async () => {
    const { app, mp, post, ops } = setup();
    const user = await freshUser(app, 'falhou@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [{ status: 'failed', statusDetail: 'failed' }]);
    await post('pix', user.auth, { plan: 'pro' }).expect(503);
    expect(ops()).toEqual(['createPixOrder', 'getOrder']);
  });
});

describe('Pix da diferença do upgrade: a order nasce sem o QR code', () => {
  beforeEach(resetDb);
  const pix = { method: 'pix' };

  it('o QR aparece depois: devolve o QR da mesma order', async () => {
    const { app, mp, post } = setup();
    const user = await essentialYearly(app, 'upqr@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [WITH_QR]);
    expect((await post('upgrade', user.auth, pix).expect(200)).body).toMatchObject({ orderId: 'ORD1', attemptId: 'ORD1', qrCode: '000201qr' });
  });

  it('já paga: vira Pro na hora, com o mesmo vencimento', async () => {
    const { app, mp, post, ops } = setup();
    const user = await essentialYearly(app, 'uppago@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [PAID]);
    expect((await post('upgrade', user.auth, pix).expect(200)).body).toEqual({ status: 'approved', attemptId: 'ORD1' });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END });
    expect(ops()).not.toContain('cancelOrder');
  });

  it('paga com valor menor que a diferença: fica retida, com o erro claro', async () => {
    const { app, mp, post } = setup();
    const user = await essentialYearly(app, 'upretido@fincontrol.dev');
    mp.nextPixOrder({ ...NO_QR, totalCents: yearlyUpgradeQuote(END, FIXED_NOW)!.amountCents - 1 }, [PAID]);
    expect((await post('upgrade', user.auth, pix).expect(409)).body.code).toBe('upgrade_held');
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('sem QR e sem pagamento: cancela, 503, e a próxima tentativa cria uma order nova', async () => {
    const { app, mp, post } = setup();
    const user = await essentialYearly(app, 'upsemqr@fincontrol.dev');
    mp.nextPixOrder(NO_QR, [WAITING_NO_QR]);
    await post('upgrade', user.auth, pix).expect(503);
    expect(mp.orders.get('ORD1')).toMatchObject({ status: 'canceled' });
    expect((await post('upgrade', user.auth, pix).expect(200)).body).toMatchObject({ orderId: 'ORD2' });
  });

  it('não deu para cancelar: a tentativa fica gravada, e o próximo clique não cria outra cobrança', async () => {
    const { app, mp, post, ops } = setup();
    const user = await essentialYearly(app, 'uppresa@fincontrol.dev');
    mp.nextPixOrder(NO_QR);
    await post('upgrade', user.auth, pix).expect(503);
    expect((await post('upgrade', user.auth, pix).expect(409)).body.code).toBe('upgrade_in_progress');
    Object.assign(mp.orders.get('ORD1')!, WITH_QR);
    expect((await post('upgrade', user.auth, pix).expect(200)).body).toMatchObject({ orderId: 'ORD1', qrCode: '000201qr' });
    expect(ops().filter((op) => op === 'createPixOrder')).toHaveLength(1);
  });
});
