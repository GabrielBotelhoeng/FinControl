import { yearlyUpgradeQuote } from '@fincontrol/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { createLogger } from '../src/infra/logger';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createBillingService } from '../src/modules/billing/billing.service';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const END = new Date(FIXED_NOW.getTime() + 182 * DAY_MS);
const QUOTE = yearlyUpgradeQuote(END, FIXED_NOW)!.amountCents;
const card = { method: 'card', cardToken: 'tok_upgrade', paymentMethodId: 'visa', cardLast4: '4242' };

function setup(overrides: Partial<typeof config> = {}) {
  const mp = fakeMercadoPago();
  const { app } = buildTestApp({ config: { ...config, ...overrides }, mercadoPago: mp.client });
  const notify = (type: string, dataId: string, eventId: string, requestId?: string) =>
    request(app)
      .post(`/api/v1/billing/webhook?data.id=${encodeURIComponent(dataId)}&type=${type}`)
      .set(signWebhook(dataId, { now: FIXED_NOW, ...(requestId ? { requestId } : {}) }))
      .send({ id: eventId, type, data: { id: dataId } });
  return { app, mp, notify };
}

/** Essencial anual ativo, no Pix ou no cartão (com a assinatura criada no Mercado Pago falso). */
async function essentialYearly(app: ReturnType<typeof setup>['app'], email: string, method: 'pix' | 'card') {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  if (method === 'card') {
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ plan: 'essential', cycle: 'yearly', cardToken: 'tok', cardLast4: '4242' }).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: END } });
  } else {
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'essential', billingCycle: 'yearly', currentPeriodEnd: END, paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
    });
  }
  return user;
}

describe('upgrade Essencial anual -> Pro anual com a diferença proporcional (sub-projeto 26)', () => {
  beforeEach(resetDb);

  it('o resumo traz a cotação, igual à do shared', async () => {
    const { app } = setup();
    const user = await essentialYearly(app, 'cota@fincontrol.dev', 'pix');
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body.billing.yearlyUpgrade).toEqual({ amountCents: QUOTE, daysLeft: 182, periodEnd: END.toISOString() });
  });

  it('Pix: QR da diferença; nada muda até pagar; pago -> Pro na hora com o mesmo vencimento; aviso repetido não aplica de novo', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'upgpix@fincontrol.dev', 'pix');
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200);
    expect(res.body).toMatchObject({ orderId: expect.any(String), qrCode: expect.any(String), qrCodeBase64: expect.any(String) });
    const orderId = res.body.orderId as string;
    expect(mp.orders.get(orderId)).toMatchObject({ totalCents: QUOTE, externalReference: `upg_${user.id}` });
    await notify('order', orderId, 'ev1').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev2').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: END, paymentMethod: 'pix', providerRef: 'ORD_old' });
    await testDb.subscription.update({ where: { userId: user.id }, data: { plan: 'essential' } });
    await notify('order', orderId, 'ev3', 'outro').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('cartão aprovado: a assinatura vai para R$ 199,90 anual ANTES do Pro; vencimento igual; o aviso depois não repete', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'upgcard@fincontrol.dev', 'card');
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
    expect(res.body).toEqual({ status: 'approved', attemptId: expect.any(String) });
    expect(mp.calls.slice(-2).map((c) => c.op)).toEqual(['createPayment', 'updatePreapproval']);
    expect(mp.calls.at(-1)).toMatchObject({ args: ['pre_1', { amountCents: 19990, frequencyMonths: 12 }] });
    expect(mp.calls.at(-2)).toMatchObject({
      args: [expect.objectContaining({ amountCents: QUOTE, cardToken: 'tok_upgrade', paymentMethodId: 'visa', externalReference: expect.stringMatching(new RegExp(`^upg_${user.id}_`)) })],
    });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: END, paymentMethod: 'card', providerRef: 'pre_1', cardLast4: '4242' });
    const paymentId = [...mp.payments.keys()][0]!;
    const before = mp.calls.length;
    await notify('payment', paymentId, 'ev4').expect(200);
    expect(mp.calls.slice(before).map((c) => c.op)).toEqual(['getPayment']);
  });

  it('cartão recusado: 422 e continua Essencial, sem mexer na assinatura', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'upgrecusa@fincontrol.dev', 'card');
    mp.nextPayment('rejected');
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(422);
    expect(res.body.detail).toBe('Cartão recusado. Confira os dados ou use outro cartão.');
    expect(mp.calls.filter((c) => c.op === 'updatePreapproval')).toHaveLength(0);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('cartão pendente: 202; vira Pro só com o aviso do pagamento aprovado', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'upgpend@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202)).body).toEqual({ status: 'pending', attemptId: expect.any(String) });
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    const paymentId = [...mp.payments.keys()][0]!;
    await notify('payment', paymentId, 'ev5').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    mp.payments.get(paymentId)!.status = 'approved';
    await notify('payment', paymentId, 'ev6').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END });
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 19990, frequencyMonths: 12 });
  });

  it('pago, mas o Mercado Pago falha ao reajustar a assinatura: nada muda e o aviso aplica depois', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'upgfalha@fincontrol.dev', 'card');
    const realUpdate = mp.client.updatePreapproval;
    mp.client.updatePreapproval = async () => {
      throw new MercadoPagoError(503, null);
    };
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202)).body).toEqual({ status: 'pending', attemptId: expect.any(String) });
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    const paymentId = [...mp.payments.keys()][0]!;
    await notify('payment', paymentId, 'ev7').expect(500);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    mp.client.updatePreapproval = realUpdate;
    await notify('payment', paymentId, 'ev7').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END });
  });

  it('valor pago menor que a diferença de agora: não aplica e fica registrado para acerto manual', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'upgmenor@fincontrol.dev', 'pix');
    const orderId = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processed';
    mp.orders.get(orderId)!.totalCents = 100;
    await notify('order', orderId, 'ev8').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    expect(await testDb.billingEvent.findUnique({ where: { id: `upgrade-held:${orderId}` } })).toMatchObject({ type: 'upgrade_held' });
  });

  it('não oferecido: trial, mensal, já Pro e menos de 1 dia -> 409 e sem cotação; cobrança desligada -> 503', async () => {
    const { app } = setup();
    const user = await essentialYearly(app, 'upgnao@fincontrol.dev', 'pix');
    const cases = [
      { status: 'trial' as const, trialEndsAt: END },
      { billingCycle: 'monthly' as const },
      { plan: 'pro' as const },
      { currentPeriodEnd: new Date(FIXED_NOW.getTime() + 3 * 3600_000) },
    ];
    for (const data of cases) {
      await testDb.subscription.update({
        where: { userId: user.id },
        data: { status: 'active', plan: 'essential', billingCycle: 'yearly', currentPeriodEnd: END, trialEndsAt: null, ...data },
      });
      await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(409);
      expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.yearlyUpgrade).toBeNull();
    }
    const off = setup({ BILLING_ENFORCED: false });
    const other = await essentialYearly(off.app, 'upgoff@fincontrol.dev', 'pix');
    await request(off.app).post('/api/v1/billing/upgrade').set(other.auth).send({ method: 'pix' }).expect(503);
  });

  it('no Essencial anual do cartão, o change não dá o Pro de graça: Pro anual -> 409 (é pelo upgrade); Pro mensal -> agendado (U7)', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'upgchange@fincontrol.dev', 'card');
    const before = mp.calls.length;
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'yearly' }).expect(409);
    expect(mp.calls.length).toBe(before);
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential', billingCycle: 'yearly', pendingPlan: 'pro', pendingCycle: 'monthly' });
  });

  it('A) assina no cartão e paga a diferença no Pix: a assinatura vai para R$ 199,90 anual e vira Pro', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'cartaopix@fincontrol.dev', 'card');
    const orderId = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev20').expect(200);
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 19990, frequencyMonths: 12 });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END, paymentMethod: 'card', providerRef: 'pre_1' });
  });

  it('B) Pix em aberto: pedir de novo devolve a MESMA order, sem criar outra; cartão no meio dá 409', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'mesmopix@fincontrol.dev', 'pix');
    const first = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body;
    const second = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body;
    expect(second).toEqual(first);
    expect(mp.calls.filter((c) => c.op === 'createPixOrder')).toHaveLength(1);
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(409);
    expect(res.body).toMatchObject({ code: 'upgrade_in_progress', detail: 'Já existe um pagamento da diferença em andamento.' });
    expect(mp.calls.filter((c) => c.op === 'createPayment')).toHaveLength(0);
  });

  it('B) Pix vencido (30 min) ou não mais pendente: gera uma order nova', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'pixvencido@fincontrol.dev', 'pix');
    const first = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    await testDb.billingEvent.update({ where: { id: `upgrade-open:${user.id}` }, data: { receivedAt: new Date(FIXED_NOW.getTime() - 31 * 60_000) } });
    // O Mercado Pago encerra a order no fim dos 30 min (PR #50: só um status final não pago libera outra cobrança).
    mp.orders.get(first)!.status = 'expired';
    const second = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    expect(second).not.toBe(first);
    mp.orders.get(second)!.status = 'expired';
    const third = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    expect(third).not.toBe(second);
  });

  it('B) cartão pendente: outro pedido (cartão ou Pix) dá 409, até o pagamento sair do pendente', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'cartaoaberto@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(409)).body.code).toBe('upgrade_in_progress');
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(409)).body.code).toBe('upgrade_in_progress');
    expect(mp.calls.filter((c) => c.op === 'createPayment')).toHaveLength(1);
    const paymentId = [...mp.payments.keys()][0]!;
    mp.payments.get(paymentId)!.status = 'rejected';
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
  });

  it('C) cartão aprovado que não pode virar Pro: 409 claro com o código upgrade_held, e fica registrado', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'cartaoheld@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    mp.client.createPayment = async (input) => ({ ...(await realCreate(input)), amountCents: 100 });
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(409);
    expect(res.body).toMatchObject({
      code: 'upgrade_held',
      detail: 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.',
    });
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    const paymentId = [...mp.payments.keys()][0]!;
    expect(await testDb.billingEvent.findUnique({ where: { id: `upgrade-held:${paymentId}` } })).not.toBeNull();
  });

  it('PR #50 (1): Essencial anual com o Pro já agendado ou pago para depois: sem oferta e sem cobrança da diferença', async () => {
    const { app } = setup();
    const user = await essentialYearly(app, 'proagendado@fincontrol.dev', 'pix');
    // Pix antecipado do Pro anual: o Pro entra no fim do Essencial (pending_from) e o período já foi estendido.
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { pendingPlan: 'pro', pendingFrom: END, currentPeriodEnd: new Date(END.getTime() + 365 * DAY_MS) },
    });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.yearlyUpgrade).toBeNull();
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(409);
    // Cartão com o Pro mensal agendado para a renovação (U7): também sem oferta.
    const other = await essentialYearly(app, 'promensal@fincontrol.dev', 'card');
    await request(app).post('/api/v1/billing/change').set(other.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect((await request(app).get('/api/v1/me/subscription').set(other.auth).expect(200)).body.billing.yearlyUpgrade).toBeNull();
  });

  it('PR #50 (2): pagamento retido (held) bloqueia o upgrade até o acerto manual: 409 upgrade_held, sem nova cobrança', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'retido@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    mp.client.createPayment = async (input) => ({ ...(await realCreate(input)), amountCents: 100 });
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(409);
    mp.client.createPayment = realCreate;
    for (const body of [card, { method: 'pix' }]) {
      expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(body).expect(409)).body.code).toBe('upgrade_held');
    }
    expect(mp.calls.filter((c) => c.op === 'createPayment' || c.op === 'createPixOrder')).toHaveLength(1);
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toEqual({
      method: 'card', status: 'held', detail: 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.', attemptId: expect.any(String), resumable: false,
    });
  });

  it('PR #50 (3): Pix já pago sem o aviso: o próximo pedido aplica agora (200 approved) em vez de gerar outro', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'semaviso@fincontrol.dev', 'pix');
    const orderId = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processed';
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body).toEqual({ status: 'approved', attemptId: expect.any(String) });
    expect(mp.calls.filter((c) => c.op === 'createPixOrder')).toHaveLength(1);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END });
  });

  it('PR #50 (3): cartão pendente que o Mercado Pago aprovou sem o aviso: o próximo pedido aplica agora, sem cobrar de novo', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'cartaosemaviso@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    mp.payments.get([...mp.payments.keys()][0]!)!.status = 'approved';
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200)).body).toEqual({ status: 'approved', attemptId: expect.any(String) });
    expect(mp.calls.filter((c) => c.op === 'createPayment')).toHaveLength(1);
    expect(await row(user.id)).toMatchObject({ plan: 'pro' });
  });

  it('PR #50 (4): a tentativa e a chave de idempotência ficam gravadas antes da cobrança; a nova tentativa usa a mesma chave', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'mesmachave@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    // A cobrança sai no Mercado Pago, mas a resposta se perde (timeout): resultado desconhecido.
    mp.client.createPayment = async (input) => {
      await realCreate(input);
      throw new MercadoPagoError(504, null);
    };
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(503);
    mp.client.createPayment = realCreate;
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
    const keys = mp.calls.filter((c) => c.op === 'createPayment').map((c) => (c.args[0] as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('PR #50 (4): recusa clara do Mercado Pago na criação (4xx): a próxima tentativa usa uma chave nova', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'chavenova@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    const keys: string[] = [];
    mp.client.createPayment = async (input) => {
      keys.push(input.idempotencyKey);
      if (keys.length === 1) throw new MercadoPagoError(400, 'invalid_token');
      return realCreate(input);
    };
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(422);
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('resumo: upgradePayment pendente, recusado pelo aviso (com o motivo) e nulo depois de aplicado ou de uma nova tentativa', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'estado@fincontrol.dev', 'card');
    const summary = async () => (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment;
    expect(await summary()).toBeNull();
    mp.nextPayment('in_process');
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    expect(await summary()).toEqual({ method: 'card', status: 'pending', detail: null, attemptId: expect.any(String), resumable: false });
    const paymentId = [...mp.payments.keys()][0]!;
    mp.payments.get(paymentId)!.status = 'rejected';
    await notify('payment', paymentId, 'ev40').expect(200);
    expect(await summary()).toEqual({ method: 'card', status: 'rejected', detail: 'Cartão recusado. Confira os dados ou use outro cartão.', attemptId: expect.any(String), resumable: false });
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
    expect(await summary()).toBeNull();
    expect(await row(user.id)).toMatchObject({ plan: 'pro' });
  });

  it('PR #50 2a (1): resposta da cobrança perdida, troca depois e aviso aprovado: a tentativa da mesma chave vira retida', async () => {
    const { app, mp, notify } = setup();
    const user = await essentialYearly(app, 'chaveperdida@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    let sent: { idempotencyKey: string; externalReference: string } | null = null;
    mp.client.createPayment = async (input) => {
      sent = input;
      await realCreate(input);
      throw new MercadoPagoError(504, null);
    };
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(503);
    mp.client.createPayment = realCreate;
    expect(sent!.externalReference).toBe(`upg_${user.id}_${sent!.idempotencyKey}`);
    // A pessoa desiste e agenda o Pro mensal: a oferta some.
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    const paymentId = [...mp.payments.keys()][0]!;
    await notify('payment', paymentId, 'ev50').expect(200);
    expect(await testDb.billingEvent.findUnique({ where: { id: `upgrade-held:${paymentId}` } })).not.toBeNull();
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toMatchObject({
      method: 'card', status: 'held', attemptId: sent!.idempotencyKey,
    });
  });

  it('PR #50 2a (2): a fase B só grava na tentativa da MESMA chave; uma tentativa mais nova não é sobrescrita', async () => {
    const { app } = setup();
    const user = await essentialYearly(app, 'cas@fincontrol.dev', 'card');
    const repo = createBillingRepository(testDb);
    await repo.withAccount(user.id, (ops) => ops.startCardAttempt('chave-nova', FIXED_NOW));
    const wrote = await repo.withAccount(user.id, (ops) => ops.settleCardAttempt('chave-velha', 'rejected', 'P_velho', FIXED_NOW));
    expect(wrote).toBe(false);
    expect(await repo.withAccount(user.id, (ops) => ops.openUpgrade())).toMatchObject({ method: 'card', status: 'pending', attemptId: 'chave-nova', paymentId: null });
    expect(await repo.withAccount(user.id, (ops) => ops.settleCardAttempt('chave-nova', 'pending', 'P_novo', FIXED_NOW))).toBe(true);
    expect(await repo.withAccount(user.id, (ops) => ops.openUpgrade())).toMatchObject({ status: 'pending', attemptId: 'chave-nova', paymentId: 'P_novo' });
  });

  it('attemptId: a resposta do cartão e o resumo dizem a qual tentativa o estado pertence', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'attempt@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    expect(res.body).toEqual({ status: 'pending', attemptId: expect.any(String) });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toEqual({
      method: 'card', status: 'pending', detail: null, attemptId: res.body.attemptId, resumable: false,
    });
    const pixUser = await essentialYearly(app, 'attemptpix@fincontrol.dev', 'pix');
    const orderId = (await request(app).post('/api/v1/billing/upgrade').set(pixUser.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    expect((await request(app).get('/api/v1/me/subscription').set(pixUser.auth).expect(200)).body.billing.upgradePayment).toMatchObject({ attemptId: orderId });
  });

  it('PR #50 3a (1): a mesma chave retomada nunca rebaixa retida ou aplicada para pendente; o estado só avança', async () => {
    const { app } = setup();
    const repo = createBillingRepository(testDb);
    for (const [email, final] of [['avancaheld@fincontrol.dev', 'held'], ['avancaapplied@fincontrol.dev', 'applied']] as const) {
      const user = await essentialYearly(app, email, 'card');
      await repo.withAccount(user.id, (ops) => ops.startCardAttempt('chave-k', FIXED_NOW));
      expect(await repo.withAccount(user.id, (ops) => ops.settleCardAttempt('chave-k', 'pending', 'P1', FIXED_NOW))).toBe(true);
      await repo.withAccount(user.id, async (ops) => {
        if (final === 'held') await ops.holdUpgrade('P1', FIXED_NOW, 'chave-k');
        else await ops.applyUpgrade('P1', FIXED_NOW, 'chave-k');
      });
      expect(await repo.withAccount(user.id, (ops) => ops.settleCardAttempt('chave-k', 'pending', 'P1', FIXED_NOW))).toBe(false);
      expect(await repo.withAccount(user.id, (ops) => ops.settleCardAttempt('chave-k', 'rejected', 'P1', FIXED_NOW))).toBe(false);
      expect(await repo.withAccount(user.id, (ops) => ops.openUpgrade())).toMatchObject({ status: final, attemptId: 'chave-k', paymentId: 'P1' });
    }
  });

  it('PR #50 3a (2): tentativa no cartão sem pagamento criado é retomável; o reenvio com o mesmo attemptId usa a mesma chave; outro attemptId dá 409', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'retomar@fincontrol.dev', 'card');
    const realCreate = mp.client.createPayment;
    const keys: string[] = [];
    mp.client.createPayment = async (input) => {
      keys.push(input.idempotencyKey);
      throw new MercadoPagoError(503, null);
    };
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(503);
    const summary = async () => (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment;
    expect(await summary()).toEqual({ method: 'card', status: 'pending', detail: null, attemptId: keys[0], resumable: true });
    const wrong = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ ...card, attemptId: 'outra-tentativa' }).expect(409);
    expect(wrong.body.code).toBe('upgrade_attempt_changed');
    mp.client.createPayment = async (input) => {
      keys.push(input.idempotencyKey);
      return realCreate(input);
    };
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ ...card, cardToken: 'tok_novo', attemptId: keys[0] }).expect(200);
    expect(res.body).toEqual({ status: 'approved', attemptId: keys[0] });
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(await summary()).toBeNull();
  });

  it('PR #50 reaberta (A): a fase B respeita o estado da tentativa: já retida -> 409 upgrade_held; já aplicada -> 200 approved', async () => {
    const { app, mp } = setup();
    for (const [email, final, status] of [['faseheld@fincontrol.dev', 'held', 409], ['faseapplied@fincontrol.dev', 'applied', 200]] as const) {
      const user = await essentialYearly(app, email, 'card');
      const realCreate = mp.client.createPayment;
      // O aviso do pagamento chega "no meio" da fase B e já resolveu a tentativa desta chave.
      mp.client.createPayment = async (input) => {
        const payment = await realCreate(input);
        await testDb.billingEvent.update({
          where: { id: `upgrade-open:${user.id}` },
          data: { type: `upgrade_card_${final}`, resourceId: `card:${input.idempotencyKey}:${payment.id}` },
        });
        return payment;
      };
      const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(status);
      mp.client.createPayment = realCreate;
      if (final === 'held') expect(res.body.code).toBe('upgrade_held');
      else expect(res.body).toEqual({ status: 'approved', attemptId: expect.any(String) });
      expect(mp.calls.filter((c) => c.op === 'updatePreapproval')).toHaveLength(0);
    }
  });

  it('PR #50 reaberta (A2): o estado muda ENTRE as fases A e B (oferta some): retida -> 409 upgrade_held; aplicada -> approved', async () => {
    const { app, mp } = setup();
    for (const [email, final] of [['entreheld@fincontrol.dev', 'held'], ['entreapplied@fincontrol.dev', 'applied']] as const) {
      const user = await essentialYearly(app, email, 'card');
      const real = createBillingRepository(testDb);
      let calls = 0;
      const repo = {
        ...real,
        withAccount: async <T>(userId: string, fn: Parameters<typeof real.withAccount<T>>[1]) => {
          calls += 1;
          if (calls === 2) {
            // Entre as fases: o aviso resolveu a tentativa desta chave e a oferta sumiu (já é Pro ou o Pro foi agendado).
            const open = await testDb.billingEvent.findUnique({ where: { id: `upgrade-open:${userId}` } });
            await testDb.billingEvent.update({ where: { id: `upgrade-open:${userId}` }, data: { type: `upgrade_card_${final}`, resourceId: `${open!.resourceId}:P9` } });
            await testDb.subscription.update({ where: { userId }, data: final === 'applied' ? { plan: 'pro' } : { pendingPlan: 'pro', pendingCycle: 'monthly' } });
          }
          return real.withAccount(userId, fn);
        },
      };
      const service = createBillingService({
        repo, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent'), webOrigin: 'https://app', testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true,
      });
      const claims = { userId: user.id, isAnonymous: false, email, name: null };
      const out = service.upgrade(claims, { method: 'card', cardToken: 'tok', paymentMethodId: 'visa', cardLast4: '4242' });
      if (final === 'held') await expect(out).rejects.toMatchObject({ status: 409, extensions: { code: 'upgrade_held' } });
      else expect(await out).toEqual({ kind: 'card', result: { status: 'approved', attemptId: expect.any(String) } });
      expect(mp.calls.filter((c) => c.op === 'createPayment')).toHaveLength(0);
    }
  });

  it('PR #50 4a (a): duas abas; a segunda manda o attemptId de uma tentativa já paga sem aviso: aplica e responde 200 (nunca 409 changed)', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'duasabas@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    const first = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    mp.payments.get([...mp.payments.keys()][0]!)!.status = 'approved';
    const second = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ ...card, attemptId: first.body.attemptId }).expect(200);
    expect(second.body).toEqual({ status: 'approved', attemptId: first.body.attemptId });
    expect(await row(user.id)).toMatchObject({ plan: 'pro' });
    expect(mp.calls.filter((c) => c.op === 'createPayment')).toHaveLength(1);
  });

  it('PR #50 4a (a): attemptId de outra tentativa: 409 changed sem reconciliar nem gravar', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'outraaba@fincontrol.dev', 'card');
    mp.nextPayment('in_process');
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(202);
    mp.payments.get([...mp.payments.keys()][0]!)!.status = 'approved';
    const before = mp.calls.length;
    const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ ...card, attemptId: 'nao-e-essa' }).expect(409);
    expect(res.body.code).toBe('upgrade_attempt_changed');
    expect(mp.calls.slice(before)).toHaveLength(0);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('PR #50 final (b): order do Pix em processing bloqueia nova cobrança (409 upgrade_in_progress); processed aplica; só status final não pago libera', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'pixprocessing@fincontrol.dev', 'pix');
    const orderId = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processing';
    for (const body of [{ method: 'pix' }, card]) {
      expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(body).expect(409)).body.code).toBe('upgrade_in_progress');
    }
    // Passados os 30 min do QR, mas ainda em processing no Mercado Pago: continua bloqueado.
    await testDb.billingEvent.update({ where: { id: `upgrade-open:${user.id}` }, data: { receivedAt: new Date(FIXED_NOW.getTime() - 40 * 60_000) } });
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(409);
    expect(mp.calls.filter((c) => c.op === 'createPixOrder' || c.op === 'createPayment')).toHaveLength(1);
    mp.orders.get(orderId)!.status = 'processed';
    expect((await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body).toEqual({ status: 'approved', attemptId: orderId });
    expect(await row(user.id)).toMatchObject({ plan: 'pro' });
  });

  it('PR #50 final (b): order do Pix com status final não pago (failed) libera uma cobrança nova', async () => {
    const { app, mp } = setup();
    const user = await essentialYearly(app, 'pixfailed@fincontrol.dev', 'pix');
    const first = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    mp.orders.get(first)!.status = 'failed';
    const second = (await request(app).post('/api/v1/billing/upgrade').set(user.auth).send({ method: 'pix' }).expect(200)).body.orderId as string;
    expect(second).not.toBe(first);
  });
});
