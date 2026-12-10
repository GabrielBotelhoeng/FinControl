import { yearlyUpgradeQuote } from '@fincontrol/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { createLogger } from '../src/infra/logger';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createUpgradeSettlement, parseSettleArgs } from '../src/modules/billing/upgrade-settlement';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const END = new Date(FIXED_NOW.getTime() + 182 * DAY_MS);
const QUOTE = yearlyUpgradeQuote(END, FIXED_NOW)!.amountCents;
const card = { method: 'card', cardToken: 'tok', paymentMethodId: 'visa', cardLast4: '4242' };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

/** Conta no Essencial anual do cartão com um upgrade RETIDO (o Mercado Pago falso devolveu um valor menor). */
async function heldCard() {
  const mp = fakeMercadoPago();
  const { app } = buildTestApp({ config, mercadoPago: mp.client });
  const user = await newUser({ email: `retido-${crypto.randomUUID()}@fincontrol.dev` });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ plan: 'essential', cycle: 'yearly', cardToken: 'tok', cardLast4: '4242' }).expect(200);
  await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: END } });
  const realCreate = mp.client.createPayment;
  mp.client.createPayment = async (input) => ({ ...(await realCreate(input)), amountCents: 100 });
  await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(409);
  mp.client.createPayment = realCreate;
  const paymentId = [...mp.payments.keys()][0]!;
  const settlement = createUpgradeSettlement({ repo: createBillingRepository(testDb), mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
  return { app, mp, user, paymentId, settlement };
}

describe('acerto manual de upgrade retido pelo comando (sub-projeto 26, CodeRabbit PR #50)', () => {
  beforeEach(resetDb);

  it('sem --confirm, só relata (nada gravado, nada no Mercado Pago) e dá a impressão digital', async () => {
    const { mp, user, paymentId, settlement } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const before = mp.calls.length;
    const report = await settlement.run({ userId: user.id, action: 'apply' });
    expect(report).toMatchObject({ done: false, verdict: 'ready', reason: null, quoteCents: QUOTE, payment: { id: paymentId, status: 'approved' } });
    expect(report.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(mp.calls.slice(before).map((c) => c.op)).toEqual(['getPreapproval', 'getPayment']);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('--apply com a impressão certa: assinatura a R$ 199,90 anual antes do Pro; tentativa aplicada; conta liberada', async () => {
    const { app, mp, user, paymentId, settlement } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const { fingerprint } = await settlement.run({ userId: user.id, action: 'apply' });
    const done = await settlement.run({ userId: user.id, action: 'apply', confirm: fingerprint });
    expect(done).toMatchObject({ done: true, verdict: 'ready' });
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 19990, frequencyMonths: 12 });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', currentPeriodEnd: END });
    expect(await testDb.billingEvent.findUnique({ where: { id: `upgrade-applied:${paymentId}` } })).not.toBeNull();
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toBeNull();
  });

  it('o estado mudou depois do relatório (impressão diferente): aborta sem gravar nem chamar o reajuste', async () => {
    const { mp, user, paymentId, settlement } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const { fingerprint } = await settlement.run({ userId: user.id, action: 'apply' });
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingPlan: 'essential', pendingCycle: 'monthly' } });
    const report = await settlement.run({ userId: user.id, action: 'apply', confirm: fingerprint });
    expect(report).toMatchObject({ done: false, verdict: 'blocked', reason: expect.stringMatching(/estado mudou/) });
    expect(mp.calls.filter((c) => c.op === 'updatePreapproval')).toHaveLength(0);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
  });

  it('--apply bloqueado quando o valor pago é menor que a diferença (o caso que reteve)', async () => {
    const { mp, user, paymentId, settlement } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = 100;
    const report = await settlement.run({ userId: user.id, action: 'apply' });
    expect(report).toMatchObject({ verdict: 'blocked', reason: expect.stringMatching(/menor que a diferença/) });
  });

  it('falha depois do reajuste: NÃO restaura o preço, sai com ESTADO INCONSISTENTE, e o relatório seguinte mostra o descompasso', async () => {
    const { mp, user, paymentId } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const real = createBillingRepository(testDb);
    const broken = {
      ...real,
      withAccount: <T>(userId: string, fn: Parameters<typeof real.withAccount<T>>[1], opts?: { timeoutMs?: number }) =>
        real.withAccount(userId, (ops) => fn({ ...ops, applyUpgrade: async () => { throw new Error('banco caiu'); } }), opts),
    };
    const settlement = createUpgradeSettlement({ repo: broken, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    const { fingerprint } = await settlement.run({ userId: user.id, action: 'apply' });
    await expect(settlement.run({ userId: user.id, action: 'apply', confirm: fingerprint })).rejects.toThrow(/ESTADO INCONSISTENTE: rode --dry-run/);
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 19990, frequencyMonths: 12 });
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });

    const ok = createUpgradeSettlement({ repo: real, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    const dry = await ok.run({ userId: user.id, action: 'apply' });
    expect(dry).toMatchObject({
      verdict: 'blocked', reason: expect.stringMatching(/--fix-price/),
      price: { mercadoPago: { amountCents: 19990, frequencyMonths: 12 }, expected: { amountCents: 10990, frequencyMonths: 12 }, mismatch: true },
    });
    // --fix-price alinha o Mercado Pago ao banco (Essencial anual) e o --apply volta a ficar pronto.
    const fix = await ok.run({ userId: user.id, action: 'fix-price' });
    expect(fix).toMatchObject({ verdict: 'ready' });
    expect(await ok.run({ userId: user.id, action: 'fix-price', confirm: fix.fingerprint })).toMatchObject({ done: true });
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 10990, frequencyMonths: 12 });
    expect(await ok.run({ userId: user.id, action: 'apply' })).toMatchObject({ verdict: 'ready', price: { mismatch: false } });
  });

  it('apply com o PUT feito e falha depois -> estorno -> refund-release recusa pelo descompasso -> fix-price -> refund-release libera', async () => {
    const { app, mp, user, paymentId } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const real = createBillingRepository(testDb);
    const broken = {
      ...real,
      withAccount: <T>(userId: string, fn: Parameters<typeof real.withAccount<T>>[1], opts?: { timeoutMs?: number }) =>
        real.withAccount(userId, (ops) => fn({ ...ops, applyUpgrade: async () => { throw new Error('banco caiu'); } }), opts),
    };
    const failing = createUpgradeSettlement({ repo: broken, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    const { fingerprint } = await failing.run({ userId: user.id, action: 'apply' });
    await expect(failing.run({ userId: user.id, action: 'apply', confirm: fingerprint })).rejects.toThrow(/ESTADO INCONSISTENTE/);
    mp.payments.get(paymentId)!.status = 'refunded';
    const ok = createUpgradeSettlement({ repo: real, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    expect(await ok.run({ userId: user.id, action: 'refund-release' })).toMatchObject({ verdict: 'blocked', reason: expect.stringMatching(/--fix-price/) });
    const fix = await ok.run({ userId: user.id, action: 'fix-price' });
    await ok.run({ userId: user.id, action: 'fix-price', confirm: fix.fingerprint });
    const rel = await ok.run({ userId: user.id, action: 'refund-release' });
    expect(rel).toMatchObject({ verdict: 'ready' });
    expect(await ok.run({ userId: user.id, action: 'refund-release', confirm: rel.fingerprint })).toMatchObject({ done: true });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toMatchObject({ status: 'rejected' });
  });

  it('falha no COMMIT da transação depois do PUT: nada gravado no banco, ESTADO INCONSISTENTE, e o relatório mostra o descompasso', async () => {
    const { mp, user, paymentId } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const real = createBillingRepository(testDb);
    const commitFails = {
      ...real,
      withAccount: <T>(userId: string, fn: Parameters<typeof real.withAccount<T>>[1], opts?: { timeoutMs?: number }) =>
        real.withAccount(userId, async (ops) => {
          await fn(ops);
          throw new Error('commit falhou');
        }, opts),
    };
    const settlement = createUpgradeSettlement({ repo: commitFails, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    const ok = createUpgradeSettlement({ repo: real, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
    const { fingerprint } = await ok.run({ userId: user.id, action: 'apply' });
    await expect(settlement.run({ userId: user.id, action: 'apply', confirm: fingerprint })).rejects.toThrow(/ESTADO INCONSISTENTE/);
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    expect(await testDb.billingEvent.findUnique({ where: { id: `upgrade-applied:${paymentId}` } })).toBeNull();
    expect(await ok.run({ userId: user.id, action: 'apply' })).toMatchObject({ verdict: 'blocked', price: { mismatch: true } });
  });

  it('resposta do PUT perdida (o MP aplica o preço): ESTADO INCONSISTENTE -> estorno -> refund-release recusa -> fix-price -> refund-release libera (CodeRabbit PR #50)', async () => {
    const { app, mp, user, paymentId, settlement } = await heldCard();
    mp.payments.get(paymentId)!.amountCents = QUOTE;
    const realUpdate = mp.client.updatePreapproval;
    mp.client.updatePreapproval = async (id, patch) => {
      await realUpdate(id, patch);
      throw new MercadoPagoError(504, null);
    };
    const { fingerprint } = await settlement.run({ userId: user.id, action: 'apply' });
    await expect(settlement.run({ userId: user.id, action: 'apply', confirm: fingerprint })).rejects.toThrow(/ESTADO INCONSISTENTE/);
    mp.client.updatePreapproval = realUpdate;
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 19990, frequencyMonths: 12 });
    expect(await row(user.id)).toMatchObject({ plan: 'essential' });
    mp.payments.get(paymentId)!.status = 'refunded';
    expect(await settlement.run({ userId: user.id, action: 'refund-release' })).toMatchObject({ verdict: 'blocked', reason: expect.stringMatching(/--fix-price/) });
    const fix = await settlement.run({ userId: user.id, action: 'fix-price' });
    expect(await settlement.run({ userId: user.id, action: 'fix-price', confirm: fix.fingerprint })).toMatchObject({ done: true });
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 10990, frequencyMonths: 12 });
    const rel = await settlement.run({ userId: user.id, action: 'refund-release' });
    expect(await settlement.run({ userId: user.id, action: 'refund-release', confirm: rel.fingerprint })).toMatchObject({ done: true });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toMatchObject({ status: 'rejected' });
  });

  it('--fix-price respeita a troca agendada e aborta pela impressão se ela muda no meio', async () => {
    const { mp, user, settlement } = await heldCard();
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingPlan: 'pro', pendingCycle: 'monthly' } });
    const fix = await settlement.run({ userId: user.id, action: 'fix-price' });
    expect(fix).toMatchObject({ verdict: 'ready', price: { expected: { amountCents: 1999, frequencyMonths: 1 }, mismatch: true } });
    await testDb.subscription.update({ where: { userId: user.id }, data: { pendingPlan: null, pendingCycle: null } });
    expect(await settlement.run({ userId: user.id, action: 'fix-price', confirm: fix.fingerprint })).toMatchObject({ done: false, reason: expect.stringMatching(/estado mudou/) });
    expect(mp.preapprovals.get('pre_1')).toMatchObject({ amountCents: 10990 });
  });

  it('--refund-release só depois do estorno no Mercado Pago; libera a conta para tentar de novo', async () => {
    const { app, mp, user, paymentId, settlement } = await heldCard();
    const blocked = await settlement.run({ userId: user.id, action: 'refund-release' });
    expect(blocked).toMatchObject({ verdict: 'blocked', reason: expect.stringMatching(/estorne no painel/) });
    mp.payments.get(paymentId)!.status = 'refunded';
    const { fingerprint } = await settlement.run({ userId: user.id, action: 'refund-release' });
    expect(await settlement.run({ userId: user.id, action: 'refund-release', confirm: fingerprint })).toMatchObject({ done: true });
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment).toMatchObject({ status: 'rejected' });
    await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(card).expect(200);
  });

  it('conta sem upgrade retido: bloqueado, nada a fazer', async () => {
    const { settlement } = await heldCard();
    const other = await newUser({ email: 'semretido@fincontrol.dev' });
    expect(await settlement.run({ userId: other.id, action: 'apply' })).toMatchObject({ verdict: 'blocked', reason: 'a conta não tem upgrade retido' });
  });

  it('argumentos: --user e um só de --apply/--refund-release/--fix-price; --dry-run ignora o --confirm', () => {
    const id = '0b6f2c1e-9d3a-4c1b-8e2f-123456789abc';
    expect(parseSettleArgs(['--user', id, '--apply'])).toEqual({ userId: id, action: 'apply', confirm: null });
    expect(parseSettleArgs(['--user', id, '--refund-release', '--confirm', 'abc'])).toEqual({ userId: id, action: 'refund-release', confirm: 'abc' });
    expect(parseSettleArgs(['--user', id, '--apply', '--confirm', 'abc', '--dry-run'])).toMatchObject({ confirm: null });
    expect(() => parseSettleArgs(['--apply'])).toThrow(/--user/);
    expect(parseSettleArgs(['--user', id, '--fix-price'])).toMatchObject({ action: 'fix-price', confirm: null });
    expect(() => parseSettleArgs(['--user', id])).toThrow(/escolha um/);
    expect(() => parseSettleArgs(['--user', id, '--apply', '--refund-release'])).toThrow(/escolha um/);
  });
});
