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

describe('assinatura na criação da conta (sub-projeto 24)', () => {
  beforeEach(resetDb);

  it('conta nova começa com 7 dias de teste do Pro e entra no histórico de teste (P3, P9)', async () => {
    const user = await newUser({ email: 'nova@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('nova@fincontrol.dev') } })).toBe(1);
  });

  it('recriar a conta com o mesmo e-mail (em outra caixa) não dá outro teste (P9, critério 5)', async () => {
    const first = await newUser({ email: 'repete@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(first.auth).expect(200);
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
    expect(await row(id)).toMatchObject({ status: 'trial' });
  });
});
