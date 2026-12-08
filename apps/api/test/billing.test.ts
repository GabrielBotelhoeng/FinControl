import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { createLogger } from '../src/infra/logger';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createBillingService } from '../src/modules/billing/billing.service';
import { createProfileRepository } from '../src/modules/profile/profile.repository';
import { createProfileService } from '../src/modules/profile/profile.service';
import { createProvisioner } from '../src/modules/profile/provisioning';
import { emailHash } from '../src/modules/subscriptions/subscriptions.repository';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok_aprovado', cardLast4: '4242' };
type App = ReturnType<typeof buildTestApp>['app'];

function setup() {
  const mp = fakeMercadoPago();
  const { app, authAdmin } = buildTestApp({ config, mercadoPago: mp.client });
  return { app, mp, authAdmin };
}

async function freshUser(app: App, email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  return user;
}

describe('POST /billing/subscribe (sub-projeto 25)', () => {
  beforeEach(resetDb);

  it('cartão aprovado: teste de 7 dias com a assinatura criada e a primeira cobrança no fim do teste (critério 1)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'assina@fincontrol.dev');
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const trialEnd = new Date(FIXED_NOW.getTime() + 7 * DAY_MS);
    expect(mp.calls[0]).toMatchObject({
      op: 'createPreapproval',
      args: [expect.objectContaining({ userId: user.id, plan: 'pro', cycle: 'monthly', cardTokenId: 'tok_aprovado', payerEmail: 'assina@fincontrol.dev', startDate: trialEnd })],
    });
    expect(await row(user.id)).toMatchObject({
      status: 'trial', trialEndsAt: trialEnd, plan: 'pro', billingCycle: 'monthly', provider: 'mercadopago', providerRef: 'pre_1', paymentMethod: 'card', cardLast4: '4242',
    });
    expect(res.body).toMatchObject({ status: 'trial', plan: 'pro', trialDaysLeft: 7 });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('assina@fincontrol.dev') } })).toBe(1);
  });

  it('cartão recusado: continua aguardando, mensagem em português e o teste não é gasto (critério 1)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'recusado@fincontrol.dev');
    mp.refuseCard();
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(422);
    expect(res.body.detail).toBe('Cartão recusado. Confira os dados ou use outro cartão.');
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    expect(await testDb.trialHistory.count()).toBe(0);
  });

  it('Mercado Pago fora do ar: 503 com a mensagem de indisponível', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'foradoar@fincontrol.dev');
    mp.goDown();
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
    expect(res.body.detail).toBe('O pagamento está indisponível agora. Tente de novo em alguns minutos.');
  });

  it('quem volta depois de expirar assina sem teste: cobrança na hora, e o estado muda só com o aviso', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'volta@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ startDate: null, plan: 'essential', cycle: 'yearly' });
    expect(await row(user.id)).toMatchObject({ status: 'expired', providerRef: 'pre_1', paymentMethod: 'card' });
  });

  it('expirada com um cartão aguardando ativação: assinar de novo cancela a primeira recorrência antes de criar a segunda (CodeRabbit PR #49)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'segunda@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan: 'essential' }).expect(200);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(mp.calls.map((c) => c.op)).toEqual(['createPreapproval', 'updatePreapproval', 'createPreapproval']);
    expect(await row(user.id)).toMatchObject({ status: 'expired', providerRef: 'pre_2', plan: 'essential', canceledAt: null });
  });

  it('a primeira recorrência foi cancelada e o cartão novo foi recusado: o cancelamento fica gravado (CodeRabbit PR #49)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'recusanova@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const realCreate = mp.client.createPreapproval;
    mp.client.createPreapproval = async () => {
      mp.client.createPreapproval = realCreate;
      throw new MercadoPagoError(400, 'cc_rejected_other_reason');
    };
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(422);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: FIXED_NOW });
  });

  it('se não der para cancelar a primeira recorrência, a segunda não é criada', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'segundafalha@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    mp.goDown();
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
    expect(mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(1);
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
  });

  it('assinatura criada no Mercado Pago e gravação local falhou: a recorrência é cancelada lá (compensação, CodeRabbit PR #49)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'compensa@fincontrol.dev');
    const real = createBillingRepository(testDb);
    const repo = {
      ...real,
      withAccount: <T>(userId: string, fn: Parameters<typeof real.withAccount<T>>[1]) =>
        real.withAccount(userId, (ops) => fn({ ...ops, saveCard: async () => { throw new Error('banco caiu'); } })),
    };
    const service = createBillingService({
      repo, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent'), webOrigin: 'https://app', testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true,
    });
    const claims = { userId: user.id, isAnonymous: false, email: 'compensa@fincontrol.dev', name: null };
    await expect(service.subscribe(claims, { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' })).rejects.toThrow('banco caiu');
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
  });

  it('o e-mail que já testou nasce bloqueado e assina sem outro teste', async () => {
    const { app, mp } = setup();
    await testDb.trialHistory.create({ data: { emailHash: emailHash('ja@fincontrol.dev'), usedAt: FIXED_NOW } });
    const user = await freshUser(app, 'ja@fincontrol.dev');
    expect(await row(user.id)).toMatchObject({ status: 'expired' });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ startDate: null });
  });

  it('dois "Assinar" ao mesmo tempo: uma assinatura só no Mercado Pago, e o teste não se perde (Review Focus 4)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'dois@fincontrol.dev');
    const [a, b] = await Promise.all([
      request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card),
      request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body.detail).toMatch(/Sua conta já tem um plano/);
    expect(mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(1);
    expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_1' });
    expect(await testDb.trialHistory.count()).toBe(1);
  });

  it('quem já tem plano recebe 409; a demo, 403; corpo inválido, 400', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'ativo@fincontrol.dev');
    await testDb.subscription.update({
      where: { userId: user.id }, data: { status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: new Date(FIXED_NOW.getTime() + 10 * DAY_MS) },
    });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(409);
    const visitor = await newUser({ isAnonymous: true });
    await request(app).post('/api/v1/billing/subscribe').set(visitor.auth).send(card).expect(403);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ plan: 'pro' }).expect(400);
  });

  it('sandbox: o e-mail do comprador de teste substitui o da conta', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_TEST_PAYER_EMAIL: 'test_user_9@testuser.com' }, mercadoPago: mp.client });
    const user = await freshUser(app, 'sandbox@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ payerEmail: 'test_user_9@testuser.com' });
  });

  it('com BILLING_ENFORCED desligado, assinar e gerar Pix respondem 503 sem chamar o Mercado Pago (CodeRabbit PR #49)', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, BILLING_ENFORCED: false }, mercadoPago: mp.client });
    const user = await freshUser(app, 'desligado@fincontrol.dev');
    const sub = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
    expect(sub.body.detail).toBe('O pagamento está indisponível agora. Tente de novo em alguns minutos.');
    await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(503);
    expect(mp.calls).toHaveLength(0);
  });

  it('com BILLING_ENFORCED desligado, o resumo diz que o pagamento está indisponível mesmo com credenciais', async () => {
    const mp = fakeMercadoPago();
    const off = buildTestApp({ config: { ...config, BILLING_ENFORCED: false }, mercadoPago: mp.client }).app;
    const user = await freshUser(off, 'resumodesligado@fincontrol.dev');
    const res = await request(off).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body.billing).toMatchObject({ available: false });
    const { app } = setup();
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing).toMatchObject({ available: true });
  });

  it('sem Mercado Pago configurado: 503', async () => {
    const { app } = buildTestApp({ config: { ...config, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined } });
    const user = await freshUser(app, 'semmp@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
  });
});

describe('POST /billing/pix (sub-projeto 25, M4)', () => {
  beforeEach(resetDb);

  it('devolve o QR code do anual sem mudar o estado (critério 2)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'pix@fincontrol.dev');
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'essential' }).expect(200);
    expect(res.body).toEqual({
      orderId: 'ORD1', qrCode: '00020126580014br.gov.bcb.pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: new Date(FIXED_NOW.getTime() + 30 * 60 * 1000).toISOString(),
    });
    expect(mp.calls[0]!.args[0]).toMatchObject({ userId: user.id, plan: 'essential', payerEmail: 'pix@fincontrol.dev' });
    expect((mp.calls[0]!.args[0] as { payerFirstName?: string }).payerFirstName).toBeUndefined();
    expect(await row(user.id)).toMatchObject({ status: 'incomplete' });
  });

  it('no sandbox, o pagador é o comprador de teste com o nome APRO (aprova o Pix de teste)', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_TEST_PAYER_EMAIL: 'test_user_9@testuser.com' }, mercadoPago: mp.client });
    const user = await freshUser(app, 'pixsandbox@fincontrol.dev');
    await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ payerEmail: 'test_user_9@testuser.com', payerFirstName: 'APRO' });
  });

  it('assinatura no cartão em vigor: 409 pedindo para cancelar antes', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'pixcartao@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(409);
    expect(res.body.detail).toMatch(/cancele a assinatura/i);
  });
});

describe('trocar plano, cancelar e trocar cartão (M7, M8; critérios 5 e 6)', () => {
  beforeEach(resetDb);

  async function activeCard(app: App, email: string, plan: 'essential' | 'pro', cycle: 'monthly' | 'yearly' = 'monthly') {
    const user = await freshUser(app, email);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan, cycle }).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + 20 * DAY_MS) } });
    return user;
  }

  it('upgrade Essencial → Pro: Pro na hora e o valor novo na próxima cobrança', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'upgrade@fincontrol.dev', 'essential');
    const res = await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { amountCents: 1999, frequencyMonths: 1 }] });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: null, pendingCycle: null });
    expect(res.body).toMatchObject({ plan: 'pro' });
  });

  it('downgrade e troca de ciclo ficam agendados para a renovação', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'downgrade@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { amountCents: 10990, frequencyMonths: 12 }] });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', billingCycle: 'monthly', pendingPlan: 'essential', pendingCycle: 'yearly' });
  });

  it('no teste, a troca vale na hora (ainda não houve cobrança)', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'notestetroca@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', plan: 'essential', billingCycle: 'yearly', pendingPlan: null });
  });

  it('duas trocas ao mesmo tempo: a conta fica com o ciclo que o Mercado Pago vai cobrar (CodeRabbit PR #49)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'corrida@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    // A primeira troca muda o Mercado Pago na hora e demora a responder; a segunda passa por ela se não houver trava.
    mp.slowUpdate(400);
    const first = request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'monthly' }).then((r) => r);
    await new Promise((r) => setTimeout(r, 100));
    const second = request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).then((r) => r);
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    const remote = mp.preapprovals.get('pre_1')!;
    const local = await row(user.id);
    expect(local?.billingCycle).toBe(remote.frequencyMonths === 12 ? 'yearly' : 'monthly');
  });

  it('"Manter meu plano atual": o change com o plano e o ciclo atuais limpa a troca agendada e volta o valor no Mercado Pago', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'mantem@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(await row(user.id)).toMatchObject({ pendingPlan: 'essential', pendingCycle: 'yearly' });
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { amountCents: 1999, frequencyMonths: 1 }] });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', billingCycle: 'monthly', pendingPlan: null, pendingCycle: null });
  });

  it('a mesma escolha não chama o Mercado Pago', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'igual@fincontrol.dev', 'pro');
    const before = mp.calls.length;
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(mp.calls.length).toBe(before);
  });

  it('cancelar mantém o acesso até o fim do período (critério 6)', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cancela@fincontrol.dev', 'pro');
    const res = await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ plan: 'pro', billing: { available: true, canceledAt: FIXED_NOW.toISOString() } });
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ status: 'active', canceledAt: FIXED_NOW });
    await request(app).get('/api/v1/accounts').set(user.auth).expect(200);
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(409);
  });

  it('conta expirada com o cartão ainda não cancelado consegue cancelar a recorrência (CodeRabbit PR #49)', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'expirada@fincontrol.dev', 'pro');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW, plan: null, billingCycle: null } });
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ status: 'expired', canceledAt: FIXED_NOW });
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(409);
  });

  it('cancelar quando o Mercado Pago já tinha cancelado: grava aqui também', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'jacancelada@fincontrol.dev', 'pro');
    mp.preapprovals.get('pre_1')!.status = 'cancelled';
    mp.refuseCard();
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ canceledAt: FIXED_NOW });
  });

  it('trocar o cartão manda o token novo e guarda só o final (critério 6)', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cartao@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'tok_novo', cardLast4: '1111' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { cardTokenId: 'tok_novo' }] });
    expect(await row(user.id)).toMatchObject({ cardLast4: '1111' });
  });

  it('cartão novo recusado: 422 e o final antigo fica', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cartaoruim@fincontrol.dev', 'pro');
    mp.refuseCard();
    const res = await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'tok_ruim', cardLast4: '0000' }).expect(422);
    expect(res.body.detail).toBe('Cartão recusado. Confira os dados ou use outro cartão.');
    expect(await row(user.id)).toMatchObject({ cardLast4: '4242' });
  });

  it('sem assinatura no cartão (aguardando, Pix, cortesia): 409 em trocar, cancelar e cartão', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'semcartao@fincontrol.dev');
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(409);
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(409);
    await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'x' }).expect(409);
  });
});

describe('excluir a conta com a assinatura em vigor (Review Focus 1)', () => {
  beforeEach(resetDb);

  it('DELETE /me cancela a assinatura no Mercado Pago antes de apagar', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'apaga@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await request(app).delete('/api/v1/me').set(user.auth).expect(204);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('Mercado Pago fora do ar: nada é apagado e a pessoa recebe "tente de novo"', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'naoapaga@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    mp.goDown();
    await request(app).delete('/api/v1/me').set(user.auth).expect(503);
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).not.toBeNull();
  });

  it('a rotina diária também cancela antes de apagar', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'rotina@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: new Date(FIXED_NOW.getTime() - 31 * DAY_MS) } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('cancelou no Mercado Pago e o Auth falhou: o cancelamento fica gravado e os dados ficam (CodeRabbit PR #49)', async () => {
    const { app, mp, authAdmin } = setup();
    const user = await freshUser(app, 'cancelafica@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    authAdmin.refuseNext = true;
    await request(app).delete('/api/v1/me').set(user.auth).expect(503);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ canceledAt: FIXED_NOW });
    expect(await testDb.deletedUser.count({ where: { id: user.id } })).toBe(0);
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
  });

  it('uma assinatura tentada no meio da exclusão é barrada: nada fica vivo no Mercado Pago (CodeRabbit PR #49)', async () => {
    const mp = fakeMercadoPago();
    const { app, deps } = buildTestApp({ config, mercadoPago: mp.client });
    const user = await freshUser(app, 'nomeio@fincontrol.dev');
    const billing = createBillingService({
      repo: createBillingRepository(testDb), mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent'), webOrigin: 'https://app', testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true,
    });
    const claims = { userId: user.id, isAnonymous: false, email: 'nomeio@fincontrol.dev', name: null };
    let during: unknown = null;
    const profile = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin: deps.authAdmin,
      beforeDelete: async (userId) => {
        // Outra aba assina enquanto a exclusão cancela o que havia.
        during = await billing.subscribe(claims, { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' }).catch((e: unknown) => e);
        await billing.cancelBeforeDelete(userId);
      },
    });
    await profile.deleteAccount(user.id);
    expect(during).toMatchObject({ status: 409 });
    expect(mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(0);
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('sem assinatura no cartão, a exclusão nem chama o Mercado Pago', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'semassinatura@fincontrol.dev');
    await request(app).delete('/api/v1/me').set(user.auth).expect(204);
    expect(mp.calls).toHaveLength(0);
  });
});
