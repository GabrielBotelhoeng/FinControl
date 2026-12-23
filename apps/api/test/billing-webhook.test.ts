import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { createLogger } from '../src/infra/logger';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' };
type App = ReturnType<typeof buildTestApp>['app'];

function setup() {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const info = vi.spyOn(logger, 'info');
  const { app } = buildTestApp({ config, mercadoPago: mp.client, logger });
  /** Um aviso como o Mercado Pago manda: data.id e type na query, assinado; o corpo só tem o id do evento. */
  const notify = (type: string, dataId: string, eventId: string, headers = signWebhook(dataId, { now: FIXED_NOW })) =>
    request(app)
      .post(`/api/v1/billing/webhook?data.id=${encodeURIComponent(dataId)}&type=${type}`)
      .set(headers)
      .send({ id: eventId, type, action: 'updated', data: { id: dataId } });
  /** Mensagens de info do log, na ordem. */
  const infos = () => info.mock.calls.map((c) => ({ fields: c[0] as unknown, msg: c[1] as unknown }));
  return { app, mp, notify, infos };
}

async function subscribed(app: App, email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
  return user;
}

describe('webhook do Mercado Pago (sub-projeto 25, critério 3)', () => {
  beforeEach(resetDb);

  it('assinatura inválida: 401 e nada muda; não precisa de login', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'forjado@fincontrol.dev');
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1', signWebhook('900', { now: FIXED_NOW, secret: 'segredo-errado-123456' })).expect(401);
    await notify('subscription_authorized_payment', '900', 'ev1', signWebhook('901', { now: FIXED_NOW })).expect(401);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
    expect(mp.calls.filter((c) => c.op === 'getAuthorizedPayment')).toHaveLength(0);
  });

  it('cobrança aprovada: active com o período novo, lido no Mercado Pago (critério 4)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'aprovada@fincontrol.dev');
    const next = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = next;
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: next, trialEndsAt: null, paymentMethod: 'card' });
  });

  it('o mesmo evento duas vezes: processado uma vez (critério 3)', async () => {
    const { app, mp, notify } = setup();
    await subscribed(app, 'repetido@fincontrol.dev');
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    expect(mp.calls.filter((c) => c.op === 'getAuthorizedPayment')).toHaveLength(1);
    expect(await testDb.billingEvent.findUnique({ where: { id: 'ev1' } })).toMatchObject({ type: 'subscription_authorized_payment', resourceId: '900', processedAt: FIXED_NOW });
  });

  it('cobrança recusada: nada muda, e o acesso segue até o fim do período (M6)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'recusada@fincontrol.dev');
    mp.authorized.set('901', { id: '901', preapprovalId: 'pre_1', status: 'recycling', paymentStatus: 'rejected' });
    await notify('subscription_authorized_payment', '901', 'ev2').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
  });

  it('downgrade agendado entra na renovação: o plano sai do valor da assinatura (critério 5)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'renova@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + DAY_MS) } });
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 365 * DAY_MS);
    mp.authorized.set('902', { id: '902', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '902', 'ev3').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'essential', billingCycle: 'yearly', pendingPlan: null, pendingCycle: null });
  });

  it('a mesma cobrança reprocessada depois de um downgrade agendado não aplica a troca nem mexe no período (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'reaplica@fincontrol.dev');
    const next = new Date(FIXED_NOW.getTime() + 30 * DAY_MS);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = next;
    mp.authorized.set('905', { id: '905', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '905', 'ev30').expect(200);
    // Como se o fim do evento ev30 não tivesse sido gravado: o mesmo evento volta a ser processado.
    await testDb.billingEvent.update({ where: { id: 'ev30' }, data: { processedAt: null } });
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'monthly' }).expect(200);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 60 * DAY_MS);
    await notify('subscription_authorized_payment', '905', 'ev30').expect(200);
    await notify('subscription_authorized_payment', '905', 'ev31', signWebhook('905', { now: FIXED_NOW, requestId: 'outro' })).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'monthly', pendingPlan: 'essential', currentPeriodEnd: next });
  });

  it('cobrança do Essencial processada depois de um upgrade para o Pro: o Pro feito depois fica (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const user = await newUser({ email: 'upgradedepois@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan: 'essential' }).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + DAY_MS) } });
    // O Mercado Pago cobrou o Essencial. O aviso lê a assinatura (ainda Essencial) e, logo depois dessa leitura, a
    // pessoa sobe para o Pro (vale na hora), antes de o aviso gravar.
    mp.authorized.set('906', { id: '906', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved', amountCents: 1099 });
    const next = new Date(FIXED_NOW.getTime() + 31 * DAY_MS);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = next;
    const realGet = mp.client.getPreapproval;
    let first = true;
    mp.client.getPreapproval = async (preId) => {
      const snapshot = await realGet(preId);
      if (first) {
        first = false;
        await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
      }
      return snapshot;
    };
    await notify('subscription_authorized_payment', '906', 'ev32').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: next });
  });

  it('assinatura cancelada pelo Mercado Pago: canceled_at, e a rotina expira no fim do período (critério 4)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'desistiu@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() - 1) } });
    mp.preapprovals.get('pre_1')!.status = 'cancelled';
    await notify('subscription_preapproval', 'pre_1', 'ev4').expect(200);
    expect(await row(user.id)).toMatchObject({ canceledAt: FIXED_NOW });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'expired' });
  });

  it('cobrança de outra assinatura da mesma conta: 200 e nada muda (Review Focus 3)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'alheio@fincontrol.dev');
    mp.preapprovals.set('pre_x', { id: 'pre_x', status: 'authorized', externalReference: user.id, nextPaymentDate: new Date(FIXED_NOW.getTime() + 400 * DAY_MS), startDate: null, amountCents: 1999, frequencyMonths: 1 });
    mp.authorized.set('903', { id: '903', preapprovalId: 'pre_x', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '903', 'ev5').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
  });

  it('Mercado Pago fora do ar no meio do aviso: 500, e o reenvio processa (Review Focus 5)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'reenvio@fincontrol.dev');
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.authorized.set('904', { id: '904', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    mp.goDown();
    await notify('subscription_authorized_payment', '904', 'ev6').expect(500);
    expect(await testDb.billingEvent.findUnique({ where: { id: 'ev6' } })).toMatchObject({ processedAt: null });
    await notify('subscription_authorized_payment', '904', 'ev6').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active' });
  });

  it('tipos que não tratamos (merchant_order) e ids estranhos: 200 sem chamar o Mercado Pago', async () => {
    const { mp, notify } = setup();
    await notify('merchant_order', '123', 'ev7').expect(200);
    await notify('subscription_preapproval', '../x', 'ev8', signWebhook('../x', { now: FIXED_NOW })).expect(200);
    expect(mp.calls).toHaveLength(0);
  });

  it('sem o segredo configurado: 503', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined }, mercadoPago: mp.client });
    await request(app).post('/api/v1/billing/webhook?data.id=1&type=order').set(signWebhook('1', { now: FIXED_NOW })).send({}).expect(503);
  });
});

describe('Pix anual pelo aviso da order (critério 2, Review Focus 2)', () => {
  beforeEach(resetDb);

  async function pixUser(app: App, email: string) {
    const user = await newUser({ email });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    return { user, orderId: res.body.orderId as string };
  }

  it('order paga: active anual com +12 meses; o aviso repetido não muda nada', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixpago@fincontrol.dev');
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev10').expect(200);
    const after = { status: 'active', plan: 'pro', billingCycle: 'yearly', paymentMethod: 'pix', providerRef: orderId, currentPeriodEnd: new Date('2027-11-11T15:00:00Z') };
    expect(await row(user.id)).toMatchObject(after);
    await notify('order', orderId, 'ev10').expect(200);
    await notify('order', orderId, 'ev11', signWebhook(orderId, { now: FIXED_NOW, requestId: 'outro' })).expect(200);
    expect(await row(user.id)).toMatchObject(after);
  });

  it('aviso repetido do Pix loga "Aviso repetido ignorado", não "Pix anual aplicado" (QA, obs. c)', async () => {
    const { app, mp, notify, infos } = setup();
    const { orderId } = await pixUser(app, 'pixlog@fincontrol.dev');
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev20').expect(200);
    await notify('order', orderId, 'ev20').expect(200);
    await notify('order', orderId, 'ev21', signWebhook(orderId, { now: FIXED_NOW, requestId: 'outro' })).expect(200);
    const pix = infos().filter((l) => l.msg === 'Pix anual aplicado' || l.msg === 'Aviso repetido ignorado');
    expect(pix).toEqual([
      { fields: { orderId }, msg: 'Pix anual aplicado' },
      { fields: { type: 'order', resourceId: orderId }, msg: 'Aviso repetido ignorado' },
      { fields: { type: 'order', resourceId: orderId }, msg: 'Aviso repetido ignorado' },
    ]);
  });

  it('Pix antigo pago depois de assinar no cartão: o cartão é cancelado no Mercado Pago antes, e o Pix vale (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixdepois@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const preId = (await row(user.id))!.providerRef!;
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev40').expect(200);
    expect(mp.preapprovals.get(preId)!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ status: 'active', paymentMethod: 'pix', providerRef: orderId, plan: 'pro', billingCycle: 'yearly' });
  });

  it('Pix pago com cartão ativo e o Mercado Pago fora do ar: 500, nada muda, e o reenvio aplica', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixforadoar@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const preId = (await row(user.id))!.providerRef!;
    mp.orders.get(orderId)!.status = 'processed';
    const realUpdate = mp.client.updatePreapproval;
    let failed = false;
    mp.client.updatePreapproval = async (...args) => {
      if (!failed) {
        failed = true;
        throw new MercadoPagoError(503, null);
      }
      return realUpdate(...args);
    };
    await notify('order', orderId, 'ev41').expect(500);
    expect(await row(user.id)).toMatchObject({ paymentMethod: 'card', providerRef: preId });
    await notify('order', orderId, 'ev41').expect(200);
    expect(mp.preapprovals.get(preId)!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ paymentMethod: 'pix', providerRef: orderId });
  });

  it('renovação antecipada no Pix para outro plano: o Pro segue até o fim do período pago e a troca entra depois (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const user = await newUser({ email: 'pixtroca@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const end = new Date(FIXED_NOW.getTime() + 5 * DAY_MS);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: end, paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
    });
    const orderId = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'essential' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev50').expect(200);
    const renewedEnd = new Date('2027-11-16T15:00:00Z');
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', pendingPlan: 'essential', pendingFrom: end, currentPeriodEnd: renewedEnd, providerRef: orderId });
    // A web confirma pela order, não pelo plano (que ainda é Pro): o resumo diz qual Pix foi pago e aplicado.
    const summary = (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body;
    expect(summary.billing).toMatchObject({ paidPlan: 'pro', pendingPlan: 'essential', paidPixOrderId: orderId });
    // A rotina diária faz a troca quando o período pago do Pro acaba (aqui, simulado puxando o fim para trás).
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: 'essential' });
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingFrom: new Date(FIXED_NOW.getTime() - 1000) } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'essential', pendingPlan: null });
  });

  it('troca agendada no Pix vale a partir da data guardada, sem esperar a rotina; dois Pix seguidos mantêm a data original (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const user = await newUser({ email: 'pixdata@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const end = new Date(FIXED_NOW.getTime() + 5 * DAY_MS);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'essential', billingCycle: 'yearly', currentPeriodEnd: end, paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
    });
    for (const ev of ['ev80', 'ev81']) {
      const orderId = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200)).body.orderId as string;
      mp.orders.get(orderId)!.status = 'processed';
      await notify('order', orderId, ev).expect(200);
    }
    expect(await row(user.id)).toMatchObject({ plan: 'essential', pendingPlan: 'pro', pendingFrom: end, currentPeriodEnd: new Date('2028-11-16T15:00:00Z') });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body).toMatchObject({ plan: 'essential' });
    // O período do Essencial acabou (a rotina ainda não rodou): o Pro já vale.
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingFrom: new Date(FIXED_NOW.getTime() - 1000) } });
    const after = (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body;
    expect(after).toMatchObject({ plan: 'pro', billing: { paidPlan: 'pro', pendingPlan: null } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: null, pendingFrom: null });
  });

  it('outro Pix pago depois da data da troca e antes da rotina: o Pro já vigente fica e o novo plano é agendado para o fim dele (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const user = await newUser({ email: 'pixjanela@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const e1 = new Date(FIXED_NOW.getTime() + 5 * DAY_MS);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'essential', billingCycle: 'yearly', currentPeriodEnd: e1, paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
    });
    const pro = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200)).body.orderId as string;
    mp.orders.get(pro)!.status = 'processed';
    await notify('order', pro, 'ev90').expect(200);
    const e2 = new Date('2027-11-16T15:00:00Z');
    // E1 passou e a rotina ainda não rodou: o Pro já vale pelo planNow, mas a linha ainda diz Essencial.
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingFrom: new Date(FIXED_NOW.getTime() - 1000) } });
    const ess = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'essential' }).expect(200)).body.orderId as string;
    mp.orders.get(ess)!.status = 'processed';
    await notify('order', ess, 'ev91').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: 'essential', pendingFrom: e2, currentPeriodEnd: new Date('2028-11-16T15:00:00Z') });
  });

  it('renovação antecipada no Pix com o mesmo plano soma o ano na hora, sem troca agendada', async () => {
    const { app, mp, notify } = setup();
    const user = await newUser({ email: 'pixmesmo@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: new Date(FIXED_NOW.getTime() + 5 * DAY_MS), paymentMethod: 'pix', provider: 'mercadopago', providerRef: 'ORD_old' },
    });
    const orderId = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200)).body.orderId as string;
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev51').expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: null, currentPeriodEnd: new Date('2027-11-16T15:00:00Z') });
  });

  it('paidPixOrderId: nulo antes de pagar e fora do Pix; o id da order depois do Pix aplicado (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixconfirma@fincontrol.dev');
    const before = (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body;
    expect(before.billing).toMatchObject({ paidPixOrderId: null });
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev60').expect(200);
    const after = (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body;
    expect(after.billing).toMatchObject({ paymentMethod: 'pix', paidPixOrderId: orderId });
  });

  it('aviso repetido de uma order já aplicada não cancela o cartão assinado depois (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixvelho@fincontrol.dev');
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev70').expect(200);
    // O ano do Pix acabou; a pessoa assina no cartão.
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW, plan: null, billingCycle: null } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const preId = (await row(user.id))!.providerRef!;
    await notify('order', orderId, 'ev71', signWebhook(orderId, { now: FIXED_NOW, requestId: 'tarde' })).expect(200);
    expect(mp.preapprovals.get(preId)!.status).toBe('authorized');
    expect(await row(user.id)).toMatchObject({ paymentMethod: 'card', providerRef: preId, canceledAt: null });
  });

  it('Pix pago por conta em cortesia: não é aplicado (a cortesia o apagaria) e fica registrado para tratamento manual (CodeRabbit PR #49)', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixcortesia@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'courtesy', plan: null, billingCycle: null } });
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev72').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy', paymentMethod: null });
    expect(await testDb.billingEvent.findUnique({ where: { id: `pix-applied:${orderId}` } })).toBeNull();
    expect(await testDb.billingEvent.findUnique({ where: { id: `pix-held:${orderId}` } })).toMatchObject({ type: 'pix_held', resourceId: orderId });
    // O reenvio não aplica nem duplica o registro.
    await notify('order', orderId, 'ev73', signWebhook(orderId, { now: FIXED_NOW, requestId: 'de-novo' })).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy' });
  });

  it('duas orders pagas somam dois anos', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'doispix@fincontrol.dev');
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev12').expect(200);
    // A segunda só nasce com a primeira já aplicada (uma order aberta por conta): soma a partir do fim do período.
    const second = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200)).body.orderId as string;
    expect(second).not.toBe(orderId);
    mp.orders.get(second)!.status = 'processed';
    await notify('order', second, 'ev13').expect(200);
    expect(await row(user.id)).toMatchObject({ currentPeriodEnd: new Date('2028-11-11T15:00:00Z') });
  });

  it('order ainda não paga, com valor errado ou de outra conta: nada muda', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixnao@fincontrol.dev');
    await notify('order', orderId, 'ev14').expect(200);
    mp.orders.get(orderId)!.status = 'processed';
    mp.orders.get(orderId)!.totalCents = 100;
    await notify('order', orderId, 'ev15').expect(200);
    mp.orders.get(orderId)!.totalCents = 19990;
    mp.orders.get(orderId)!.externalReference = 'pix_00000000-0000-0000-0000-000000000000_pro';
    await notify('order', orderId, 'ev16').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete' });
  });
});
