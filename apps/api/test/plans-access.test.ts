import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser, type TestUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const enforced = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: true, COURTESY_EMAILS: ['cortesia@fincontrol.dev'] } }).app;
const off = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: false } }).app;
const later = new Date(FIXED_NOW.getTime() + 30 * DAY_MS);

const PRO_GETS = ['/assistant/config', '/assets', '/net-worth', '/debts', '/loans', '/banks', '/reports/export.pdf?from=2026-11&to=2026-11', '/reports/export.xlsx?from=2026-11&to=2026-11'];

type State = 'trial' | 'essential' | 'pro' | 'expired' | 'courtesy' | 'trial-ended';

async function userIn(app: Express, state: State): Promise<TestUser> {
  const user = await newUser({ email: state === 'courtesy' ? 'cortesia@fincontrol.dev' : `${state}@fincontrol.dev` });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  const data: Record<State, object> = {
    // Sub-projeto 25: a conta nova nasce aguardando pagamento; o teste vem do cartão (aqui, direto no banco).
    trial: { status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) },
    courtesy: {},
    essential: { status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: later },
    pro: { status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: later },
    expired: { status: 'expired', trialEndsAt: null, expiredAt: new Date(FIXED_NOW.getTime() - DAY_MS) },
    // O cron ainda não passou: o status continua `trial`, mas o teste acabou (Review Focus 1).
    'trial-ended': { status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() - 1) },
  };
  if (Object.keys(data[state]).length > 0) await testDb.subscription.update({ where: { userId: user.id }, data: data[state] });
  return user;
}

describe('acesso por plano com BILLING_ENFORCED ligada (critério 2)', () => {
  beforeEach(resetDb);

  it.each(['trial', 'pro', 'courtesy'] as const)('%s usa as rotas do Pro e vê o patrimônio no painel', async (state) => {
    const user = await userIn(enforced, state);
    for (const path of PRO_GETS) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).not.toBe(402);
    }
    expect((await request(enforced).get('/api/v1/dashboard/summary').set(user.auth)).body).toHaveProperty('netWorth');
  });

  it('Essencial recebe 402 plan_required nas rotas do Pro e o painel sem patrimônio', async () => {
    const user = await userIn(enforced, 'essential');
    for (const path of PRO_GETS) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).toBe(402);
      expect(res.body, path).toMatchObject({ code: 'plan_required', plan: 'pro', status: 402 });
    }
    // O resto do Essencial continua: relatório na tela, CSV, lançamentos.
    await request(enforced).get('/api/v1/reports?from=2026-11&to=2026-11').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/reports/export.csv?from=2026-11&to=2026-11').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/transactions').set(user.auth).expect(200);
    const summary = await request(enforced).get('/api/v1/dashboard/summary').set(user.auth).expect(200);
    expect(summary.body).not.toHaveProperty('netWorth');
  });

  it.each(['expired', 'trial-ended'] as const)('%s recebe 402 subscription_expired em tudo, exceto as rotas da conta', async (state) => {
    const user = await userIn(enforced, state);
    for (const path of ['/accounts', '/transactions', '/dashboard/summary', '/assets', '/notifications']) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).toBe(402);
      expect(res.body.code, path).toBe('subscription_expired');
      expect(typeof res.body.deleteAt, path).toBe('string');
    }
    await request(enforced).get('/api/v1/me').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/subscription').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/export').set(user.auth).expect(200);
    // Só os pares método + rota da lista (Review Focus 3).
    expect((await request(enforced).patch('/api/v1/me').set(user.auth).send({ name: 'Outro' })).status).toBe(402);
    expect((await request(enforced).post('/api/v1/me/export').set(user.auth)).status).toBe(402);
    await request(enforced).delete('/api/v1/me').set(user.auth).expect(204);
  });

  it('a demo é sempre Pro (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    await request(enforced).get('/api/v1/assets').set(visitor.auth).expect(200);
  });
});

describe('rotas de pagamento abertas no bloqueio (sub-projeto 25)', () => {
  beforeEach(resetDb);

  it('conta bloqueada chega às rotas de pagamento: nunca 402 no POST /billing/*; o resto continua 402', async () => {
    const user = await userIn(enforced, 'expired');
    const res = await request(enforced).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' });
    expect(res.status).not.toBe(402);
    await request(enforced).get('/api/v1/billing/pix').set(user.auth).expect(402);
  });
});

describe('avisos do aparelho na saída da conta bloqueada', () => {
  beforeEach(resetDb);

  const endpoint = 'https://fcm.googleapis.com/fcm/send/aparelho';
  const subscribed = (userId: string, id = endpoint) => testDb.pushSubscription.create({ data: { userId, endpoint: id, p256dh: 'p', auth: 'a' } });
  const endpoints = async () => (await testDb.pushSubscription.findMany({ orderBy: { endpoint: 'asc' } })).map((s) => s.endpoint);

  it.each(['expired', 'trial-ended'] as const)('%s apaga a inscrição deste aparelho, e só ela', async (state) => {
    const user = await userIn(enforced, state);
    await subscribed(user.id);
    await subscribed(user.id, `${endpoint}-outro`);
    await request(enforced).post('/api/v1/push/unsubscribe').set(user.auth).send({ endpoint }).expect(204);
    expect(await endpoints()).toEqual([`${endpoint}-outro`]);
  });

  it('a conta bloqueada não apaga a inscrição de outra conta', async () => {
    const user = await userIn(enforced, 'expired');
    const other = await userIn(enforced, 'pro');
    await subscribed(other.id);
    await request(enforced).post('/api/v1/push/unsubscribe').set(user.auth).send({ endpoint }).expect(204);
    expect(await endpoints()).toEqual([endpoint]);
  });

  it('o resto do push continua bloqueado', async () => {
    const user = await userIn(enforced, 'expired');
    await request(enforced).get('/api/v1/push/config').set(user.auth).expect(402);
    await request(enforced).get('/api/v1/push/unsubscribe').set(user.auth).expect(402);
    await request(enforced).post('/api/v1/push/subscriptions').set(user.auth).send({ endpoint, keys: { p256dh: 'p', auth: 'a' } }).expect(402);
    await request(enforced).post('/api/v1/push/test').set(user.auth).expect(402);
  });

  it('sem login, 401', async () => {
    await request(enforced).post('/api/v1/push/unsubscribe').send({ endpoint }).expect(401);
  });
});

describe('BILLING_ENFORCED desligada (critério 3)', () => {
  beforeEach(resetDb);

  it('nada é bloqueado, mesmo com a linha expirada ou Essencial', async () => {
    const expired = await userIn(off, 'expired');
    await request(off).get('/api/v1/accounts').set(expired.auth).expect(200);
    const essential = await userIn(off, 'essential');
    await request(off).get('/api/v1/assets').set(essential.auth).expect(200);
    expect((await request(off).get('/api/v1/dashboard/summary').set(essential.auth)).body).toHaveProperty('netWorth');
  });
});

describe('relatórios na tela sem a evolução das dívidas fora do Pro (P2, P6)', () => {
  beforeEach(resetDb);

  const REPORT = '/api/v1/reports?from=2026-09&to=2026-11';

  /** Conta com uma dívida com credor (criada enquanto é Pro), depois levada ao estado pedido. */
  async function withDebt(app: Express, state: State): Promise<TestUser> {
    const user = await newUser({ email: `relatorio-${state}-${crypto.randomUUID()}@fincontrol.dev` });
    // Sub-projeto 25: a conta nova nasce aguardando pagamento; o teste do Pro vem do cartão (aqui, direto no banco).
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'trial', trialEndsAt: later } });
    await request(app)
      .post('/api/v1/debts')
      .set(user.auth)
      .send({ name: 'Crediário', creditor: 'Loja de Móveis', kind: 'store', originalAmount: 100000, since: '2026-03-10', currentAmount: 130000 })
      .expect(201);
    const data = {
      essential: { status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: later },
      pro: { status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: later },
    } as const;
    if (state === 'essential' || state === 'pro') await testDb.subscription.update({ where: { userId: user.id }, data: data[state] });
    return user;
  }

  it('Essencial: o relatório na tela não traz a evolução das dívidas', async () => {
    const user = await withDebt(enforced, 'essential');
    const res = await request(enforced).get(REPORT).set(user.auth).expect(200);
    expect(res.body.debts).toEqual([]);
    expect(res.body.monthly.length).toBeGreaterThan(0);
  });

  it.each(['pro', 'trial'] as const)('%s: o relatório traz a evolução das dívidas', async (state) => {
    const user = await withDebt(enforced, state);
    const res = await request(enforced).get(REPORT).set(user.auth).expect(200);
    expect(res.body.debts).toHaveLength(res.body.monthly.length);
    expect(res.body.debts.at(-1).others).toBe(130000);
  });

  it('chave desligada: igual a hoje, mesmo com a linha no Essencial', async () => {
    const user = await withDebt(off, 'essential');
    const res = await request(off).get(REPORT).set(user.auth).expect(200);
    expect(res.body.debts).toHaveLength(res.body.monthly.length);
    expect(res.body.debts.at(-1).others).toBe(130000);
  });
});
