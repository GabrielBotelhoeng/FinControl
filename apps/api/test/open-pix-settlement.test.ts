import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { createLogger } from '../src/infra/logger';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createOpenPixSettlement, parseOpenPixArgs } from '../src/modules/billing/open-pix-settlement';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const MIN = 60_000;

function setup() {
  const mp = fakeMercadoPago();
  const { app, authAdmin } = buildTestApp({ config, mercadoPago: mp.client });
  const freshUser = async (email: string) => {
    const user = await newUser({ email });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    return user;
  };
  /** Uma order aberta sem `pix-open`, como as criadas antes dele. */
  const old = (id: string, userId: string, minutesAgo: number, status = 'action_required') => {
    mp.orders.set(id, { id, status, statusDetail: null, externalReference: `pix_${userId}_pro`, totalCents: 19990, qrCode: 'qr', qrCodeBase64: 'cXI=' });
    mp.orderDates.set(id, new Date(FIXED_NOW.getTime() - minutesAgo * MIN));
  };
  const open = (userId: string) => testDb.billingEvent.findUnique({ where: { id: `pix-open:${userId}` } });
  const command = createOpenPixSettlement({ repo: createBillingRepository(testDb), mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent') });
  /** Relatório e, em seguida, a gravação com a impressão dele. */
  const apply = async () => command.run({ confirm: (await command.run({ confirm: null })).fingerprint });
  const status = (id: string) => mp.orders.get(id)?.status;
  return { app, authAdmin, mp, freshUser, old, open, command, apply, status };
}

describe('billing:open-pix: as orders Pix abertas criadas antes do pix-open', () => {
  beforeEach(resetDb);

  it('sem --confirm só mostra: nada é gravado nem cancelado', async () => {
    const t = setup();
    const user = await t.freshUser('mostra@fincontrol.dev');
    t.old('ORDA', user.id, 10);
    t.old('ORDB', user.id, 90);
    const report = await t.command.run({ confirm: null });
    expect(report).toMatchObject({ done: false, orders: [{ orderId: 'ORDB', action: 'cancel' }, { orderId: 'ORDA', action: 'link' }] });
    expect([await t.open(user.id), t.status('ORDB'), t.mp.calls]).toEqual([null, 'action_required', []]);
  });

  it('liga a mais nova que ainda pode ser paga e cancela as outras; gerar o Pix de novo volta para ela', async () => {
    const t = setup();
    const user = await t.freshUser('liga@fincontrol.dev');
    t.old('ORDVELHA', user.id, 90, 'created');
    t.old('ORDDUPLA', user.id, 20);
    t.old('ORDNOVA', user.id, 10);
    const report = await t.apply();
    expect(report).toMatchObject({ done: true, failed: 0 });
    expect(['ORDVELHA', 'ORDDUPLA', 'ORDNOVA'].map(t.status)).toEqual(['canceled', 'canceled', 'action_required']);
    expect(await t.open(user.id)).toMatchObject({ type: 'pix_open_pro', resourceId: 'ORDNOVA', receivedAt: new Date(FIXED_NOW.getTime() - 10 * MIN) });
    const again = await request(t.app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    expect(again.body).toMatchObject({ orderId: 'ORDNOVA' });
    expect((await t.command.run({ confirm: null })).orders).toEqual([]);
  });

  it('conta que já tem pix-open: a dela não é tocada, e a antiga é cancelada', async () => {
    const t = setup();
    const user = await t.freshUser('ja-tem@fincontrol.dev');
    const { body } = await request(t.app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    t.old('ORDANTIGA', user.id, 5);
    await t.apply();
    expect([t.status('ORDANTIGA'), t.status(body.orderId), (await t.open(user.id))?.resourceId]).toEqual(['canceled', 'action_required', body.orderId]);
  });

  it('conta excluída: cancela; conta desconhecida, ou Pix da diferença do upgrade: não mexe', async () => {
    const t = setup();
    const gone = await t.freshUser('excluida@fincontrol.dev');
    await request(t.app).delete('/api/v1/me').set(gone.auth).expect(204);
    t.old('ORDEXCLUIDA', gone.id, 5);
    t.old('ORDFORA', '11111111-1111-4111-8111-111111111111', 5);
    t.old('ORDUPG', gone.id, 5);
    t.mp.orders.get('ORDUPG')!.externalReference = `upg_${gone.id}`;
    const report = await t.apply();
    expect(report.orders.map((o) => [o.orderId, o.action, o.result])).toEqual([['ORDEXCLUIDA', 'cancel', 'canceled'], ['ORDFORA', 'unknown', null]]);
    expect(['ORDEXCLUIDA', 'ORDFORA', 'ORDUPG'].map(t.status)).toEqual(['canceled', 'action_required', 'action_required']);
    expect(await t.open(gone.id)).toBeNull();
  });

  it('conta em exclusão provisória: não mexe; se a exclusão volta atrás, a order segue lá', async () => {
    const t = setup();
    const leaving = await t.freshUser('saindo@fincontrol.dev');
    t.old('ORDSAINDO', leaving.id, 5);
    await testDb.deletedUser.create({ data: { id: leaving.id } });
    const report = await t.apply();
    expect(report).toMatchObject({ done: true, failed: 0, orders: [{ orderId: 'ORDSAINDO', action: 'deleting', result: null }] });
    expect([t.status('ORDSAINDO'), await t.open(leaving.id)]).toEqual(['action_required', null]);
    await testDb.deletedUser.delete({ where: { id: leaving.id } });
    expect((await t.apply()).orders).toMatchObject([{ action: 'link', result: 'linked' }]);
  });

  it('a exclusão começa entre a lista e a gravação: a order não é cancelada', async () => {
    const t = setup();
    const user = await t.freshUser('saiu-no-meio@fincontrol.dev');
    t.old('ORDA', user.id, 90);
    const { fingerprint } = await t.command.run({ confirm: null });
    const real = t.mp.client.getOrder;
    t.mp.client.getOrder = async (id) => {
      await testDb.deletedUser.createMany({ data: [{ id: user.id }], skipDuplicates: true });
      return real(id);
    };
    expect(await t.command.run({ confirm: fingerprint })).toMatchObject({ failed: 1, orders: [{ result: 'changed' }] });
    expect(t.status('ORDA')).toBe('action_required');
  });

  it('dois ao mesmo tempo: o segundo não faz nada, e depois do primeiro volta a rodar', async () => {
    const t = setup();
    const user = await t.freshUser('dois@fincontrol.dev');
    t.old('ORDA', user.id, 90);
    const { fingerprint } = await t.command.run({ confirm: null });
    const real = t.mp.client.cancelOrder;
    let second: Awaited<ReturnType<typeof t.command.run>> | undefined;
    t.mp.client.cancelOrder = async (id) => {
      second = await t.command.run({ confirm: fingerprint });
      return real(id);
    };
    expect(await t.command.run({ confirm: fingerprint })).toMatchObject({ done: true, orders: [{ result: 'canceled' }] });
    expect(second).toMatchObject({ done: false, reason: expect.stringContaining('outro'), orders: [] });
    expect(await t.command.run({ confirm: null })).toMatchObject({ reason: null, orders: [] });
  });

  it('o estado mudou desde o relatório: nada é feito', async () => {
    const t = setup();
    const user = await t.freshUser('mudou@fincontrol.dev');
    t.old('ORDA', user.id, 90);
    const { fingerprint } = await t.command.run({ confirm: null });
    t.old('ORDB', user.id, 10);
    expect(await t.command.run({ confirm: fingerprint })).toMatchObject({ done: false, reason: expect.stringContaining('mudou') });
    expect([t.status('ORDA'), await t.open(user.id)]).toEqual(['action_required', null]);
  });

  it('paga no meio, ou presa em processamento: não é perdida nem dada como cancelada', async () => {
    const t = setup();
    const user = await t.freshUser('no-meio@fincontrol.dev');
    t.old('ORDPAGA', user.id, 90);
    t.old('ORDPRESA', user.id, 80, 'processing');
    const real = t.mp.client.cancelOrder;
    t.mp.client.cancelOrder = async (id) => {
      if (id === 'ORDPAGA') t.mp.orders.get(id)!.status = 'processed';
      return real(id);
    };
    const report = await t.apply();
    expect(report.orders.map((o) => [o.orderId, o.result])).toEqual([['ORDPAGA', 'paid'], ['ORDPRESA', 'failed']]);
    expect(report.failed).toBe(1);
  });

  it('a pessoa gerou outro Pix entre a lista e a gravação: a antiga não toma o lugar dele', async () => {
    const t = setup();
    const user = await t.freshUser('corrida@fincontrol.dev');
    t.old('ORDA', user.id, 10);
    const { fingerprint } = await t.command.run({ confirm: null });
    const real = t.mp.client.getOrder;
    let first = true;
    t.mp.client.getOrder = async (id) => {
      // Fora da trava da conta, logo antes de o comando gravar.
      if (first) {
        first = false;
        await testDb.billingEvent.create({ data: { id: `pix-open:${user.id}`, type: 'pix_open_pro', resourceId: 'ORDOUTRA', receivedAt: FIXED_NOW } });
      }
      return real(id);
    };
    const report = await t.command.run({ confirm: fingerprint });
    expect(report.orders).toMatchObject([{ orderId: 'ORDA', result: 'changed' }]);
    expect([report.failed, (await t.open(user.id))?.resourceId, t.status('ORDA')]).toEqual([1, 'ORDOUTRA', 'action_required']);
  });

  it('argumentos: sem --confirm, ou com --dry-run, só mostra; o que não conhece é erro', () => {
    expect(parseOpenPixArgs([])).toEqual({ confirm: null });
    expect(parseOpenPixArgs(['--confirm', 'abc'])).toEqual({ confirm: 'abc' });
    expect(parseOpenPixArgs(['--dry-run', '--confirm', 'abc'])).toEqual({ confirm: null });
    expect(() => parseOpenPixArgs(['--confirm'])).toThrow(/impressão/);
    expect(() => parseOpenPixArgs(['--apply'])).toThrow(/--apply/);
  });
});
