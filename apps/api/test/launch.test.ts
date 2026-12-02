import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/domain/plans';
import { prepareLaunch } from '../src/modules/subscriptions/launch';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const { app } = buildTestApp();
const LAUNCH = new Date(FIXED_NOW.getTime() + 60 * DAY_MS);
const sub = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

async function account(data: object | null, opts: { isAnonymous?: boolean } = {}) {
  const user = await newUser({ isAnonymous: opts.isAnonymous, email: `lancamento-${crypto.randomUUID()}@fincontrol.dev` });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  if (data) await testDb.subscription.update({ where: { userId: user.id }, data });
  return user.id;
}

describe('comando de lançamento (P12, critério 9)', () => {
  beforeEach(resetDb);

  it('dá 7 dias a partir do lançamento a quem tem teste nulo ou vencido, marca a cortesia e cria a linha que faltar', async () => {
    const launchTrial = await account({ trialEndsAt: null });
    const oldTrial = await account({ trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
    const runningTrial = await account({ trialEndsAt: new Date(LAUNCH.getTime() + 3 * DAY_MS) });
    const missing = await account(null);
    await testDb.subscription.delete({ where: { userId: missing } });
    const courtesy = await account({ trialEndsAt: null });
    const paid = await account({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: new Date(LAUNCH.getTime() + DAY_MS) });
    const demo = await account(null, { isAnonymous: true });

    const result = await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [courtesy] });

    const launchEnd = new Date(LAUNCH.getTime() + 7 * DAY_MS);
    expect(result).toEqual({ created: 1, courtesy: 1, trialsStarted: 3, graceRestarted: 0 });
    expect(await sub(launchTrial)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(oldTrial)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(missing)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(runningTrial)).toMatchObject({ trialEndsAt: new Date(LAUNCH.getTime() + 3 * DAY_MS) });
    expect(await sub(courtesy)).toMatchObject({ status: 'courtesy', trialEndsAt: null });
    expect(await sub(paid)).toMatchObject({ status: 'active' });
    expect(await sub(demo)).toBeNull();
  });

  it('quem já estava bloqueado antes do lançamento (P9 com a chave desligada) tem a carência contada do lançamento', async () => {
    const blocked = await account({ status: 'expired', expiredAt: FIXED_NOW });
    expect((await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] })).graceRestarted).toBe(1);
    expect(await sub(blocked)).toMatchObject({ status: 'expired', expiredAt: LAUNCH });
  });

  it('dry-run conta, mas não grava nada; rodar duas vezes não muda o resultado', async () => {
    const id = await account({ trialEndsAt: null });
    expect((await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [], dryRun: true })).trialsStarted).toBe(1);
    expect(await sub(id)).toMatchObject({ trialEndsAt: null });
    await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] });
    expect(await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] })).toEqual({ created: 0, courtesy: 0, trialsStarted: 0, graceRestarted: 0 });
  });
});
