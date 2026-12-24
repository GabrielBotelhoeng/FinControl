import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { createLogger } from '../src/infra/logger';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createBillingService } from '../src/modules/billing/billing.service';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' };
const HOUR = 3_600_000;
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const held = async () => (await testDb.billingEvent.findMany({ where: { type: 'charge_held' }, orderBy: { id: 'asc' } })).map((e) => e.id);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const errors = vi.spyOn(logger, 'error');
  const warns = vi.spyOn(logger, 'warn');
  const { app } = buildTestApp({ config, mercadoPago: mp.client, logger });
  const freshUser = async (email: string) => {
    const user = await newUser({ email });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    return { ...user, email };
  };
  type User = Awaited<ReturnType<typeof freshUser>>;
  const subscribe = (user: User, body: object = card) => request(app).post('/api/v1/billing/subscribe').set(user.auth).send(body);
  let events = 0;
  const notify = (type: string, dataId: string) =>
    request(app).post(`/api/v1/billing/webhook?data.id=${dataId}&type=${type}`).set(signWebhook(dataId, { now: FIXED_NOW })).send({ id: `ev-${++events}`, type, data: { id: dataId } });
  const daily = () => request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
  const stray = (id: string, externalReference: string) =>
    mp.preapprovals.set(id, { id, status: 'authorized', externalReference, nextPaymentDate: null, startDate: null, amountCents: 1999, frequencyMonths: 1 });
  const charge = (id: string, preapprovalId: string) => mp.authorized.set(id, { id, preapprovalId, status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
  const status = (id: string) => mp.preapprovals.get(id)?.status;
  /** Conta expirada com uma assinatura no cartão (`pre_1`) ainda viva, esperando a primeira cobrança. */
  const withPrevious = async (email: string) => {
    const user = await freshUser(email);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await subscribe(user).expect(200);
    return user;
  };
  /** O serviço com um pedaço do repositório trocado. */
  const service = (repo: Partial<ReturnType<typeof createBillingRepository>>) =>
    createBillingService({
      repo: { ...createBillingRepository(testDb), ...repo }, mp: mp.client, clock: () => FIXED_NOW, logger, webOrigin: 'https://app.dev',
      testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true, recoverDelaysMs: [0],
    });
  const claims = (user: User) => ({ userId: user.id, email: user.email, isAnonymous: false }) as never;
  const refuseNew = () => {
    const real = mp.client.createPreapproval;
    mp.client.createPreapproval = async () => {
      throw new MercadoPagoError(400, 'cc_rejected_other_reason');
    };
    return () => {
      mp.client.createPreapproval = real;
    };
  };
  return { app, mp, errors, warns, freshUser, subscribe, notify, daily, stray, charge, status, withPrevious, service, claims, refuseNew };
}
/** Para simular a API caindo antes de registrar a cobrança. */
const crash = async (): Promise<never> => {
  throw new Error('a API caiu');
};

describe('cobrança aplicada e cobrança para estorno nunca convivem', () => {
  beforeEach(resetDb);
  const charged = { charged: { plan: 'pro', cycle: 'monthly' } as const, periodEnd: new Date(FIXED_NOW.getTime() + 30 * 24 * HOUR) };

  it('a cobrança está sendo aplicada quando outro aviso quer guardá-la: espera, e não vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('corrida-aplica@fincontrol.dev');
    const repo = createBillingRepository(testDb);
    let hold: Promise<string> | undefined;
    await repo.withAccount(user.id, async (ops) => {
      await ops.activateCharge('pre_1', '980', charged, FIXED_NOW);
      hold = repo.holdCharge('980', user.id, 'pre_1', FIXED_NOW);
      await pause(200);
    });
    expect(await hold).toBe('applied');
    expect(await held()).toEqual([]);
  });

  it('a cobrança está sendo guardada quando outro aviso a aplica: espera, e a tira da lista', async () => {
    const t = setup();
    const user = await t.withPrevious('corrida-guarda@fincontrol.dev');
    const repo = createBillingRepository(testDb);
    let apply: Promise<string | null> | undefined;
    await testDb.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('charge'), hashtext('981'))`;
      await tx.billingEvent.create({ data: { id: 'charge-held:981', type: 'charge_held', resourceId: `${user.id}:pre_1`, receivedAt: FIXED_NOW, processedAt: FIXED_NOW } });
      apply = repo.withAccount(user.id, (ops) => ops.activateCharge('pre_1', '981', charged, FIXED_NOW));
      await pause(200);
    });
    expect(await apply).toBe('released');
    expect(await held()).toEqual([]);
    expect(await testDb.billingEvent.count({ where: { id: 'charge-applied:981' } })).toBe(1);
  });

  it('a que já estava na lista e foi aplicada: um log diz para não estornar', async () => {
    const t = setup();
    const user = await t.withPrevious('nao-estornar@fincontrol.dev');
    await testDb.billingEvent.create({ data: { id: 'charge-held:982', type: 'charge_held', resourceId: `${user.id}:pre_1`, receivedAt: FIXED_NOW, processedAt: FIXED_NOW } });
    t.charge('982', 'pre_1');
    await t.notify('subscription_authorized_payment', '982').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active' });
    expect(t.warns).toHaveBeenCalledWith(expect.objectContaining({ chargeId: '982' }), expect.stringContaining('não estornar'));
  });
});

describe('assinar com uma assinatura pausada ainda ligada à conta', () => {
  beforeEach(resetDb);

  it.each(['recusado', 'aceito'])('cartão novo %s: a pausada não é cancelada, e a cobrança dela não vai para o estorno', async (what) => {
    const t = setup();
    const user = await t.withPrevious('pausada@fincontrol.dev');
    t.mp.preapprovals.get('pre_1')!.status = 'paused';
    await t.notify('subscription_preapproval', 'pre_1').expect(200);
    expect((await row(user.id))?.canceledAt).not.toBeNull();
    t.charge('983', 'pre_1');
    if (what === 'recusado') t.refuseNew();
    await t.subscribe(user).expect(what === 'recusado' ? 422 : 200);
    expect(t.status('pre_1')).toBe('paused');
    expect(await held()).toEqual([]);
    if (what === 'aceito') {
      // Trocada pela nova, já não é de nenhuma conta: a rotina não deixa as duas vivas.
      await t.daily();
      expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'authorized']);
      return;
    }
    // Continua ligada: o aviso atrasado da cobrança libera o acesso.
    await t.notify('subscription_authorized_payment', '983').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', providerRef: 'pre_1' });
  });

  it('pausada e depois retomada lá: está viva e cobra, então é cancelada quando a nova entra', async () => {
    const t = setup();
    const user = await t.withPrevious('retomada@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { canceledAt: FIXED_NOW } });
    await t.subscribe(user).expect(200);
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'authorized']);
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_2', canceledAt: null });
  });
});

describe('a anterior só é cancelada depois de a nova estar gravada', () => {
  beforeEach(resetDb);

  it('cartão novo recusado: a anterior continua viva e valendo', async () => {
    const t = setup();
    const user = await t.withPrevious('recusa-nova@fincontrol.dev');
    t.refuseNew();
    await t.subscribe(user).expect(422);
    expect(t.status('pre_1')).toBe('authorized');
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
  });

  it('a nova foi criada e não gravada: ela é cancelada, a anterior continua valendo, e a rotina registra o que a nova cobrou', async () => {
    const t = setup();
    const user = await t.withPrevious('sem-gravar@fincontrol.dev');
    t.charge('992', 'pre_2');
    const real = createBillingRepository(testDb);
    const withAccount: typeof real.withAccount = (id, fn, opts) =>
      real.withAccount(id, (ops) => fn(opts?.timeoutMs ? { ...ops, saveCard: crash } : ops), opts);
    await expect(t.service({ withAccount }).subscribe(t.claims(user), card as never)).rejects.toThrow('a API caiu');
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['authorized', 'cancelled']);
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    await t.daily();
    expect(await held()).toEqual(['charge-held:992']);
  });

  it('a nova entrou, mas cancelar a anterior falhou: assinar dá certo, e a rotina diária cancela a anterior', async () => {
    const t = setup();
    const user = await t.withPrevious('falha-anterior@fincontrol.dev');
    const real = t.mp.client.updatePreapproval;
    t.mp.client.updatePreapproval = crash;
    await t.subscribe(user).expect(200);
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_2', canceledAt: null });
    expect(t.errors).toHaveBeenCalledWith(expect.objectContaining({ userId: user.id, preapprovalId: 'pre_1' }), expect.stringContaining('anterior'));
    t.mp.client.updatePreapproval = real;
    expect((await t.daily()).body.strays).toEqual({ canceled: 1, unknown: 0, failed: 0 });
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'authorized']);
  });

  it('a anterior trocada tinha uma cobrança aprovada sem aviso: vai para o estorno, porque a pessoa pagou as duas', async () => {
    const t = setup();
    const user = await t.withPrevious('pagou-duas@fincontrol.dev');
    t.charge('984', 'pre_1');
    await t.subscribe(user).expect(200);
    expect(await held()).toEqual(['charge-held:984']);
  });
});

describe('a API caiu entre cancelar e registrar as cobranças: a rotina diária registra', () => {
  beforeEach(resetDb);

  it('sobra cancelada ao assinar, com a transação desfeita: registrada uma vez, com um log só', async () => {
    const t = setup();
    const user = await t.freshUser('caiu-assinar@fincontrol.dev');
    t.stray('pre_sobra', user.id);
    t.charge('985', 'pre_sobra');
    const accept = t.refuseNew();
    await expect(t.service({ holdCharge: crash }).subscribe(t.claims(user), card as never)).rejects.toMatchObject({ status: 422 });
    accept();
    expect([t.status('pre_sobra'), await held()]).toEqual(['cancelled', []]);
    t.errors.mockClear();
    expect((await t.daily()).body.strays).toEqual({ canceled: 0, unknown: 0, failed: 0 });
    await t.daily();
    expect(await held()).toEqual(['charge-held:985']);
    expect(t.errors).toHaveBeenCalledTimes(1);
  });

  it('sobra cancelada pelo aviso, sem conseguir ler as cobranças: a rotina registra, mesmo com a busca das vivas fora do ar', async () => {
    const t = setup();
    const user = await t.freshUser('caiu-aviso@fincontrol.dev');
    t.stray('pre_sobra', user.id);
    t.charge('986', 'pre_sobra');
    t.mp.setChargesDown(true);
    await t.notify('subscription_preapproval', 'pre_sobra').expect(200);
    t.mp.setChargesDown(false);
    t.mp.setSearchDown(true);
    expect((await t.daily()).body.strays).toEqual({ canceled: 0, unknown: 0, failed: 1 });
    expect(await held()).toEqual(['charge-held:986']);
  });

  it('conta excluída: a cobrança sem aviso vai para o estorno; a que deu acesso, não', async () => {
    const t = setup();
    const user = await t.withPrevious('caiu-excluida@fincontrol.dev');
    t.charge('987', 'pre_1');
    await t.notify('subscription_authorized_payment', '987').expect(200);
    t.charge('988', 'pre_1');
    await request(t.app).delete('/api/v1/me').set(user.auth).expect(204);
    await t.daily();
    expect(await held()).toEqual(['charge-held:988']);
  });

  it('a pessoa cancelou e excluiu a conta em seguida: a cobrança sem aviso vai para o estorno só depois da exclusão', async () => {
    const t = setup();
    const user = await t.withPrevious('cancelou-excluiu@fincontrol.dev');
    t.charge('991', 'pre_1');
    await request(t.app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    await t.daily();
    expect(await held()).toEqual([]);
    await request(t.app).delete('/api/v1/me').set(user.auth).expect(204);
    await t.daily();
    expect(await held()).toEqual(['charge-held:991']);
  });

  it('cancelada pelo painel do Mercado Pago, e a conta excluída depois: a cobrança sem aviso vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('painel-excluiu@fincontrol.dev');
    t.mp.preapprovals.get('pre_1')!.status = 'cancelled';
    await t.notify('subscription_preapproval', 'pre_1').expect(200);
    t.charge('993', 'pre_1');
    await request(t.app).delete('/api/v1/me').set(user.auth).expect(204);
    await t.daily();
    expect(await held()).toEqual(['charge-held:993']);
  });

  it('exclusão que falhou: a assinatura ainda é a da conta, e o aviso pode aplicar a cobrança; nada vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('exclusao-parou@fincontrol.dev');
    t.charge('989', 'pre_1');
    await t.service({}).cancelBeforeDelete(user.id);
    await t.daily();
    expect([t.status('pre_1'), await held()]).toEqual(['cancelled', []]);
  });

  it('cartão trocado pelo Pix pago: a cobrança do cartão sem aviso vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('caiu-pix@fincontrol.dev');
    t.charge('990', 'pre_1');
    t.mp.orders.set('ORD90', { id: 'ORD90', status: 'processed', statusDetail: null, externalReference: `pix_${user.id}_pro`, totalCents: 19990, qrCode: null, qrCodeBase64: null });
    await t.notify('order', 'ORD90').expect(200);
    expect(await row(user.id)).toMatchObject({ providerRef: 'ORD90' });
    await t.daily();
    expect(await held()).toEqual(['charge-held:990']);
  });

  it('cancelada há mais de 48 h: a rotina não a lê mais', async () => {
    const t = setup();
    const user = await t.freshUser('antiga@fincontrol.dev');
    for (const [id, hours] of [['velha', 49], ['nova', 47]] as const) {
      t.stray(`pre_${id}`, user.id);
      t.mp.preapprovals.get(`pre_${id}`)!.status = 'cancelled';
      t.charge(`99${hours}`, `pre_${id}`);
      await testDb.billingEvent.create({ data: { id: `preapproval-canceled:pre_${id}`, type: 'preapproval_canceled', resourceId: `${user.id}:pre_${id}`, receivedAt: new Date(FIXED_NOW.getTime() - hours * HOUR) } });
    }
    await t.daily();
    expect(await held()).toEqual(['charge-held:9947']);
  });
});
