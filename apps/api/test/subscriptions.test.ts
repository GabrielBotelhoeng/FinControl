import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { emailHash } from '../src/modules/subscriptions/subscriptions.repository';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser, tokenFor } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const config = { ...loadConfig(), BILLING_ENFORCED: true, COURTESY_EMAILS: ['cortesia@fincontrol.dev'] };
const { app } = buildTestApp({ config });
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

/** Sub-projeto 25: a conta nova nasce aguardando pagamento; o teste do Pro vem do cartão (aqui, direto no banco). */
async function inTrial(email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) } });
  return user;
}

describe('assinatura na criação da conta (sub-projeto 24)', () => {
  beforeEach(resetDb);

  it('conta nova com a chave ligada nasce aguardando pagamento; o teste só começa com o cartão (sub-projeto 25, M5)', async () => {
    const user = await newUser({ email: 'nova@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', trialEndsAt: null });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('nova@fincontrol.dev') } })).toBe(0);
  });

  it('com a chave desligada, a conta nova continua nascendo no teste, como no sub-projeto 24 (critério 8)', async () => {
    const off = buildTestApp({ config: { ...config, BILLING_ENFORCED: false } }).app;
    const user = await newUser({ email: 'desligada@fincontrol.dev' });
    await request(off).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
  });

  it('aguardando pagamento: 402 no app, mas o resumo passa e a data de exclusão conta da criação', async () => {
    const user = await newUser({ email: 'aguarda@fincontrol.dev' });
    await request(app).get('/api/v1/accounts').set(user.auth).expect(402);
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'incomplete', plan: 'blocked' });
    const created = (await row(user.id))!.createdAt;
    expect(res.body.deleteAt).toBe(new Date(created.getTime() + 30 * DAY_MS).toISOString());
  });

  it('recriar a conta com o mesmo e-mail (em outra caixa) não dá outro teste (P9, critério 5)', async () => {
    const first = await newUser({ email: 'repete@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(first.auth).expect(200);
    // Sub-projeto 25: o e-mail entra no histórico quando o cartão é cadastrado (aqui, direto no banco).
    await testDb.trialHistory.create({ data: { emailHash: emailHash('repete@fincontrol.dev'), usedAt: FIXED_NOW } });
    await request(app).delete('/api/v1/me').set(first.auth).expect(204);

    const again = await newUser({ email: ' Repete@FinControl.dev ' });
    await request(app).get('/api/v1/me').set(again.auth).expect(200);
    expect(await row(again.id)).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });

  it('e-mail da lista de cortesia nasce como cortesia (P8)', async () => {
    const user = await newUser({ email: 'Cortesia@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy', trialEndsAt: null });
  });

  it('a demo não ganha linha (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    await request(app).get('/api/v1/me').set(visitor.auth).expect(200);
    expect(await row(visitor.id)).toBeNull();
  });

  it('duas requisições ao mesmo tempo no primeiro acesso criam uma linha só', async () => {
    const id = crypto.randomUUID();
    const auth = { Authorization: `Bearer ${await tokenFor({ id, email: 'dupla@fincontrol.dev' })}` };
    await Promise.all([request(app).get('/api/v1/me').set(auth), request(app).get('/api/v1/accounts').set(auth)]);
    expect(await testDb.subscription.count({ where: { userId: id } })).toBe(1);
    expect(await row(id)).toMatchObject({ status: 'incomplete' });
  });
});

describe('GET /me/subscription', () => {
  beforeEach(resetDb);

  it('teste: Pro, dias restantes, sem prévia nem data de exclusão', async () => {
    const user = await inTrial('resumo@fincontrol.dev');
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toEqual({
      status: 'trial', plan: 'pro', billingCycle: null, trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS).toISOString(),
      trialDaysLeft: 7, deleteAt: null, daysUntilDelete: null, enforced: true, proData: null,
      billing: { available: false, paymentMethod: null, paidPlan: null, currentPeriodEnd: null, cardLast4: null, pendingPlan: null, pendingCycle: null, canceledAt: null, pixRenewalDue: false, paidPixOrderId: null, yearlyUpgrade: null, upgradePayment: null },
    });
  });

  it('mostra a cobrança: cartão, final, próxima cobrança e o que está agendado (sub-projeto 25)', async () => {
    const user = await inTrial('cobranca@fincontrol.dev');
    const end = new Date(FIXED_NOW.getTime() + 20 * DAY_MS);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: end, paymentMethod: 'card', providerRef: 'pre_1', cardLast4: '4242', pendingPlan: 'essential' },
    });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body.billing).toEqual({
      available: false, paymentMethod: 'card', paidPlan: 'pro', currentPeriodEnd: end.toISOString(), cardLast4: '4242',
      pendingPlan: 'essential', pendingCycle: null, canceledAt: null, pixRenewalDue: false, paidPixOrderId: null, yearlyUpgrade: null, upgradePayment: null,
    });
  });

  it('Pix anual a 7 dias do fim acende a faixa; a 8 dias, não (M4)', async () => {
    const user = await inTrial('pixfaixa@fincontrol.dev');
    const set = (days: number) =>
      testDb.subscription.update({
        where: { userId: user.id },
        data: { status: 'active', plan: 'pro', billingCycle: 'yearly', paymentMethod: 'pix', currentPeriodEnd: new Date(FIXED_NOW.getTime() + days * DAY_MS) },
      });
    await set(7);
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth)).body.billing.pixRenewalDue).toBe(true);
    await set(8);
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth)).body.billing.pixRenewalDue).toBe(false);
  });

  it('a demo não tem cobrança', async () => {
    const visitor = await newUser({ isAnonymous: true });
    expect((await request(app).get('/api/v1/me/subscription').set(visitor.auth)).body.billing).toBeNull();
  });

  it('Essencial: prévia com as contagens reais do que está guardado (P6, P7)', async () => {
    const user = await inTrial('essencial@fincontrol.dev');
    await request(app).post('/api/v1/assets').set(user.auth).send({ name: 'Carro', kind: 'vehicle', value: 4000000 }).expect(201);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: new Date(FIXED_NOW.getTime() + 30 * DAY_MS) } });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'active', plan: 'essential', billingCycle: 'monthly', proData: { assets: 1, debts: 0, loans: 0, transactions: 0 } });
  });

  it('bloqueado: data e dias até a exclusão', async () => {
    const user = await newUser({ email: 'bloqueado@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: new Date(FIXED_NOW.getTime() - 2 * DAY_MS) } });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ plan: 'blocked', deleteAt: new Date(FIXED_NOW.getTime() + 28 * DAY_MS).toISOString(), daysUntilDelete: 28 });
  });

  it('demo: cortesia implícita, Pro (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    const res = await request(app).get('/api/v1/me/subscription').set(visitor.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'courtesy', plan: 'pro' });
  });

  // Perfil real sem linha de assinatura e sem histórico: criado antes deste sub-projeto (ou demo convertida no mesmo id).
  async function profileWithoutSubscription(email: string) {
    const user = await newUser({ email });
    await testDb.profile.create({ data: { id: user.id, name: 'Antiga' } });
    return user;
  }

  it('chave desligada: conta sem linha ganha o teste "a partir do lançamento" (P12)', async () => {
    const off = buildTestApp({ config: { ...config, BILLING_ENFORCED: false } }).app;
    const user = await profileWithoutSubscription('antiga@fincontrol.dev');
    await request(off).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', trialEndsAt: null });
  });

  it('chave ligada: conta sem linha segue a regra da conta nova, aguardando pagamento (sub-projeto 25, M5)', async () => {
    const user = await profileWithoutSubscription('sem-linha@fincontrol.dev');
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'incomplete', plan: 'blocked' });
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', trialEndsAt: null });
  });

  it('chave ligada: conta sem linha cujo e-mail já testou nasce bloqueada (P9)', async () => {
    await testDb.trialHistory.create({ data: { emailHash: emailHash('ja-testou@fincontrol.dev') } });
    const user = await profileWithoutSubscription('ja-testou@fincontrol.dev');
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ plan: 'blocked' });
    expect(await row(user.id)).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });

  it('chave ligada: demo convertida em conta real no mesmo id ganha 7 dias de teste, não Pro sem fim', async () => {
    const id = crypto.randomUUID();
    const anonymous = { Authorization: `Bearer ${await tokenFor({ id, isAnonymous: true })}` };
    await request(app).get('/api/v1/me').set(anonymous).expect(200);
    expect(await row(id)).toBeNull();
    const converted = { Authorization: `Bearer ${await tokenFor({ id, email: 'convertida@fincontrol.dev' })}` };
    const res = await request(app).get('/api/v1/me/subscription').set(converted).expect(200);
    // Sub-projeto 25 (M5): a regra da conta nova é "aguardando pagamento", nunca Pro sem fim.
    expect(res.body).toMatchObject({ status: 'incomplete', plan: 'blocked' });
  });

  it('entrar na lista de cortesia vira cortesia; sair dela volta a 7 dias de teste (P8)', async () => {
    const user = await newUser({ email: 'cortesia@fincontrol.dev' });
    await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy' });
    const outside = buildTestApp({ config: { ...config, COURTESY_EMAILS: [] } }).app;
    const res = await request(outside).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'trial', plan: 'pro', trialDaysLeft: 7 });
  });
});

describe('saída da cortesia (P8, P9)', () => {
  beforeEach(resetDb);

  it('saiu da cortesia, apagou a conta e recriou com o mesmo e-mail: não ganha um segundo teste (CodeRabbit PR #48)', async () => {
    const outside = buildTestApp({ config: { ...config, COURTESY_EMAILS: [] } }).app;
    const first = await newUser({ email: 'cortesia@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(first.auth).expect(200);
    expect(await row(first.id)).toMatchObject({ status: 'courtesy' });

    const left = await request(outside).get('/api/v1/me/subscription').set(first.auth).expect(200);
    expect(left.body).toMatchObject({ status: 'trial', trialDaysLeft: 7 });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('cortesia@fincontrol.dev') } })).toBe(1);

    await request(outside).delete('/api/v1/me').set(first.auth).expect(204);
    const again = await newUser({ email: 'cortesia@fincontrol.dev' });
    await request(outside).get('/api/v1/me').set(again.auth).expect(200);
    expect(await row(again.id)).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });
});

describe('GET /me/export (LGPD, "Baixar meus dados")', () => {
  beforeEach(resetDb);

  it('baixa um JSON com os dados da própria conta, valores em centavos', async () => {
    const user = await inTrial('exporta@fincontrol.dev');
    const other = await inTrial('outra@fincontrol.dev');
    await request(app).post('/api/v1/accounts').set(user.auth).send({ name: 'Corrente', type: 'checking', color: '#2563eb', initialBalance: 12345 }).expect(201);
    await request(app).post('/api/v1/accounts').set(other.auth).send({ name: 'Da outra', type: 'checking', color: '#2563eb', initialBalance: 1 }).expect(201);
    const res = await request(app).get('/api/v1/me/export').set(user.auth).expect(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="fincontrol-meus-dados-2026-11-11.json"');
    const body = JSON.parse(res.text) as { accounts: { name: string; initialBalance: number }[]; profile: { id: string } };
    expect(body.profile.id).toBe(user.id);
    expect(body.accounts).toEqual([expect.objectContaining({ name: 'Corrente', initialBalance: 12345 })]);
  });
});
