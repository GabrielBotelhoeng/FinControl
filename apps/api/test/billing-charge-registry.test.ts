import { readFileSync } from 'node:fs';
import request from 'supertest';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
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
/** Espera alguém entrar na fila de uma trava (`pg_advisory_xact_lock`): quem a segura só segue depois disso. */
async function someoneWaits(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await testDb.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    if (row!.n > 0) return;
    await pause(25);
  }
  throw new Error('ninguém esperou pela trava');
}

function setup() {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const errors = vi.spyOn(logger, 'error');
  const warns = vi.spyOn(logger, 'warn');
  const { app, authAdmin } = buildTestApp({ config, mercadoPago: mp.client, logger });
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
  const service = (repo: Partial<ReturnType<typeof createBillingRepository>>, extra: { rereadLimitMs?: number; sweepLimitMs?: number; mp?: null } = {}) =>
    createBillingService({
      repo: { ...createBillingRepository(testDb), ...repo }, mp: mp.client, clock: () => FIXED_NOW, logger, webOrigin: 'https://app.dev',
      testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true, recoverDelaysMs: [0], accountEmail: authAdmin.emailOf, ...extra,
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
  const remove = (user: User) => request(app).delete('/api/v1/me').set(user.auth);
  return { app, authAdmin, remove, mp, errors, warns, freshUser, subscribe, notify, daily, stray, charge, status, withPrevious, service, claims, refuseNew };
}
/** Adianta o `Date.now()` do prazo da rotina, sem esperar de verdade. */
function fastClock(): (ms: number) => void {
  const real = Date.now;
  let ahead = 0;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
  onTestFinished(() => spy.mockRestore());
  return (ms) => {
    ahead += ms;
  };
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
      await someoneWaits();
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
      await someoneWaits();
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

  it('a que já tinha dado acesso e ainda estava na lista de estorno: sai da lista, e o log diz para não estornar', async () => {
    const t = setup();
    const user = await t.withPrevious('ja-aplicada@fincontrol.dev');
    t.charge('997', 'pre_1');
    await t.notify('subscription_authorized_payment', '997').expect(200);
    const applied = await row(user.id);
    // Uma linha antiga, de antes da trava por cobrança.
    await testDb.billingEvent.create({ data: { id: 'charge-held:997', type: 'charge_held', resourceId: `${user.id}:pre_1`, receivedAt: FIXED_NOW, processedAt: FIXED_NOW } });
    t.warns.mockClear();
    await t.notify('subscription_authorized_payment', '997').expect(200);
    expect(await held()).toEqual([]);
    expect(t.warns).toHaveBeenCalledWith(expect.objectContaining({ chargeId: '997' }), expect.stringContaining('não estornar'));
    // Sem dar acesso de novo.
    expect(await row(user.id)).toEqual(applied);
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

  it('a API caiu ao trocar o cartão pelo Pix, depois de cancelar o cartão: a cobrança dele não se perde', async () => {
    const t = setup();
    const user = await t.withPrevious('caiu-pix-meio@fincontrol.dev');
    t.charge('994', 'pre_1');
    t.mp.orders.set('ORD91', { id: 'ORD91', status: 'processed', statusDetail: null, externalReference: `pix_${user.id}_pro`, totalCents: 19990, qrCode: null, qrCodeBase64: null });
    const real = createBillingRepository(testDb);
    const withAccount: typeof real.withAccount = (id, fn, opts) => real.withAccount(id, (ops) => fn({ ...ops, applyPix: crash }), opts);
    const sign = signWebhook('ORD91', { now: FIXED_NOW });
    await expect(t.service({ withAccount }).notify({ xSignature: sign['x-signature'], xRequestId: sign['x-request-id'], dataId: 'ORD91', type: 'order', eventId: 'ev-caiu' })).rejects.toThrow('a API caiu');
    expect(t.status('pre_1')).toBe('cancelled');
    // O aviso do cancelamento chega antes do reenvio do Pix: no reenvio, já não há cartão a cancelar.
    await t.notify('subscription_preapproval', 'pre_1').expect(200);
    await t.notify('order', 'ORD91').expect(200);
    await t.daily();
    expect(await held()).toEqual(['charge-held:994']);
  });

  it('a rotina cancela as vivas antes de reler as cobranças, e a releitura tem limite de tempo', async () => {
    const t = setup();
    const user = await t.freshUser('ordem@fincontrol.dev');
    t.stray('pre_nota', user.id);
    t.mp.preapprovals.get('pre_nota')!.status = 'cancelled';
    t.charge('995', 'pre_nota');
    await createBillingRepository(testDb).noteCanceled(user.id, 'pre_nota', FIXED_NOW);
    t.stray('pre_viva', user.id);
    const statuses: (string | undefined)[] = [];
    const real = t.mp.client.listCharges;
    t.mp.client.listCharges = async (id) => {
      if (id === 'pre_nota') statuses.push(t.status('pre_viva'));
      return real(id);
    };
    expect(await t.service({}, { rereadLimitMs: 0 }).sweepStrays()).toEqual({ canceled: 1, unknown: 0, failed: 1 });
    expect([t.status('pre_viva'), statuses, await held()]).toEqual(['cancelled', [], []]);
    expect(t.errors).toHaveBeenCalledWith(expect.objectContaining({ left: 1 }), expect.stringContaining('tempo'));
    t.stray('pre_viva', user.id);
    expect((await t.daily()).body.strays).toEqual({ canceled: 1, unknown: 0, failed: 0 });
    expect([statuses, await held()]).toEqual([['cancelled'], ['charge-held:995']]);
  });

  it('a releitura que parou no meio continua de onde parou, sem deixar as últimas vencerem', async () => {
    const t = setup();
    const user = await t.freshUser('progresso@fincontrol.dev');
    const repo = createBillingRepository(testDb);
    for (const [id, hours] of [['a', 40], ['b', 30], ['c', 20]] as const) await repo.noteCanceled(user.id, `pre_${id}`, new Date(FIXED_NOW.getTime() - hours * HOUR));
    const read: string[] = [];
    t.mp.client.listCharges = async (id) => {
      read.push(id);
      await pause(120);
      // Uma que falha sempre também perde a vez: não segura as outras.
      if (id === 'pre_a') throw new MercadoPagoError(503, null);
      return [];
    };
    // Só cabe uma por rodada.
    for (let i = 0; i < 3; i++) await t.service({}, { rereadLimitMs: 100 }).sweepStrays();
    expect(read).toEqual(['pre_a', 'pre_b', 'pre_c']);
    // O prazo de 48 h continua contando do cancelamento.
    expect((await testDb.billingEvent.findUnique({ where: { id: 'preapproval-canceled:pre_a' } }))?.receivedAt).toEqual(new Date(FIXED_NOW.getTime() - 40 * HOUR));
  });

  it('a rotina cancela as vivas antes de terminar as exclusões pendentes', async () => {
    const t = setup();
    const leaving = await t.freshUser('pendente-antes@fincontrol.dev');
    t.authAdmin.failNext = true;
    await t.remove(leaving).expect(202);
    const user = await t.freshUser('viva-antes@fincontrol.dev');
    t.stray('pre_viva', user.id);
    const seen: (string | undefined)[] = [];
    const real = t.authAdmin.deleteUser;
    t.authAdmin.deleteUser = async (id) => {
      seen.push(t.status('pre_viva'));
      return real(id);
    };
    expect((await t.daily()).body).toMatchObject({ deleted: 1, strays: { canceled: 1 } });
    expect(seen).toEqual(['cancelled']);
  });

  it('cancelar as vivas tem limite de tempo: o resto conta como falha e fica para a próxima', async () => {
    const t = setup();
    const user = await t.freshUser('limite-vivas@fincontrol.dev');
    t.stray('pre_viva', user.id);
    expect(await t.service({}, { sweepLimitMs: 0 }).sweepStrays()).toEqual({ canceled: 0, unknown: 0, failed: 1 });
    expect(t.status('pre_viva')).toBe('authorized');
    expect(t.errors).toHaveBeenCalledWith(expect.objectContaining({ left: 1 }), expect.stringContaining('tempo'));
  });

  it('a varredura que parou no meio continua de onde parou, e a que falha sempre não segura as outras', async () => {
    const t = setup();
    const user = await t.freshUser('varredura-segue@fincontrol.dev');
    for (const id of ['pre_a', 'pre_b', 'pre_c']) t.stray(id, user.id);
    const skip = fastClock();
    const read: string[] = [];
    const real = t.mp.client.getPreapproval;
    t.mp.client.getPreapproval = async (id) => {
      read.push(id);
      skip(100_000);
      if (id === 'pre_a') throw new MercadoPagoError(503, null);
      return real(id);
    };
    const round = () => t.service({}).sweepStrays();
    // Só cabe uma por rodada; depois da última, volta ao começo.
    for (let i = 0; i < 4; i++) await round();
    expect(read).toEqual(['pre_a', 'pre_b', 'pre_c', 'pre_a']);
    expect(['pre_a', 'pre_b', 'pre_c'].map(t.status)).toEqual(['authorized', 'cancelled', 'cancelled']);
    // A rodada que vê todas não deixa ponto de parada.
    t.mp.client.getPreapproval = real;
    await t.service({}).sweepStrays();
    expect(await testDb.billingEvent.count({ where: { type: 'sweep_cursor' } })).toBe(0);
  });

  it('o ponto de parada continua valendo se a assinatura dele saiu da lista', async () => {
    const t = setup();
    const user = await t.freshUser('varredura-saiu@fincontrol.dev');
    for (const id of ['pre_a', 'pre_c']) t.stray(id, user.id);
    await createBillingRepository(testDb).saveSweepCursor('known', 'pre_b', FIXED_NOW);
    const read: string[] = [];
    const real = t.mp.client.getPreapproval;
    t.mp.client.getPreapproval = async (id) => {
      read.push(id);
      return real(id);
    };
    await t.service({}).sweepStrays();
    expect(read.filter((id, i) => read.indexOf(id) === i)).toEqual(['pre_c', 'pre_a']);
  });

  it('as com referência de conta vêm primeiro, e as sem referência ainda têm a sua vez', async () => {
    const t = setup();
    const user = await t.freshUser('varredura-ordem@fincontrol.dev');
    t.stray('pre_1sem', 'outra-integracao');
    for (const id of ['pre_2', 'pre_3', 'pre_4']) t.stray(id, user.id);
    const skip = fastClock();
    const read: string[] = [];
    const real = t.mp.client.getPreapproval;
    t.mp.client.getPreapproval = async (id) => {
      read.push(id);
      skip(40_000);
      return real(id);
    };
    // Dos 90 s, 67,5 s são das com referência (cabem duas de 40 s), e o resto é das outras.
    const out = await t.service({}).sweepStrays();
    expect(read).toEqual(['pre_2', 'pre_3', 'pre_1sem']);
    expect(out).toMatchObject({ canceled: 2, unknown: 1, failed: 1 });
  });

  it('o prazo é conferido antes do banco: muitas assinaturas de contas não estouram o tempo', async () => {
    const t = setup();
    const user = await t.freshUser('varredura-prazo@fincontrol.dev');
    for (const id of ['pre_a', 'pre_b']) t.stray(id, user.id);
    const skip = fastClock();
    const asked: string[] = [];
    const isLinked = async (id: string) => {
      asked.push(id);
      skip(100_000);
      return true;
    };
    const round = () => t.service({ isLinked }).sweepStrays();
    await round();
    expect(asked).toEqual(['pre_a']);
    await round();
    expect(asked).toEqual(['pre_a', 'pre_b']);
  });

  it('sem conseguir ler nem guardar o ponto de parada, a varredura roda do começo', async () => {
    const t = setup();
    const user = await t.freshUser('varredura-cursor@fincontrol.dev');
    t.stray('pre_viva', user.id);
    expect(await t.service({ sweepCursor: crash, saveSweepCursor: crash }).sweepStrays()).toMatchObject({ canceled: 1 });
    expect(t.status('pre_viva')).toBe('cancelled');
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

describe('excluir a conta cancela todas as assinaturas vivas dela', () => {
  beforeEach(resetDb);
  /** Trocada pela nova (`pre_2`), mas o cancelamento da anterior falhou: `pre_1` ainda viva. */
  const replacedAlive = async (t: ReturnType<typeof setup>, email: string) => {
    const user = await t.withPrevious(email);
    t.authAdmin.emails.set(user.id, email);
    const real = t.mp.client.updatePreapproval;
    t.mp.client.updatePreapproval = crash;
    await t.subscribe(user).expect(200);
    t.mp.client.updatePreapproval = real;
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['authorized', 'authorized']);
    return user;
  };

  it('a anterior cujo cancelamento falhou também é cancelada', async () => {
    const t = setup();
    const user = await replacedAlive(t, 'exclui-anterior@fincontrol.dev');
    await t.remove(user).expect(204);
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'cancelled']);
  });

  it('a pausada trocada pela nova também é cancelada, mesmo fora da busca, e a cobrança dela vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('exclui-pausada@fincontrol.dev');
    t.mp.preapprovals.get('pre_1')!.status = 'paused';
    await t.subscribe(user).expect(200);
    expect(await testDb.billingEvent.count({ where: { id: 'preapproval-canceled:pre_1' } })).toBe(1);
    t.charge('996', 'pre_1');
    t.mp.hideInSearch('pre_1', 1);
    await t.remove(user).expect(204);
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'cancelled']);
    await t.daily();
    expect(await held()).toEqual(['charge-held:996']);
  });

  it('trocou de e-mail: a busca usa o de hoje, e a antiga é achada pela anotação', async () => {
    const t = setup();
    const user = await replacedAlive(t, 'antes@fincontrol.dev');
    // Assinou antes de a tentativa ser gravada: sem ela, a busca é a do e-mail.
    await testDb.billingEvent.delete({ where: { id: `subscribe-attempt:${user.id}` } });
    t.authAdmin.emails.set(user.id, 'Depois@FinControl.dev');
    await t.remove(user).expect(204);
    expect(t.mp.searchEmails.at(-1)).toBe('depois@fincontrol.dev');
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'cancelled']);
  });

  it('a resposta ao assinar se perdeu e nada foi gravado: o rastro da tentativa faz a exclusão achar a sobra', async () => {
    const t = setup();
    const user = await t.freshUser('so-sobra@fincontrol.dev');
    const attempts = () => testDb.billingEvent.count({ where: { id: `subscribe-attempt:${user.id}` } });
    const real = t.mp.client.createPreapproval;
    let before = 0;
    t.mp.client.createPreapproval = async (input) => {
      // Lido em outra conexão: já está gravado quando o pedido sai, mesmo que a API caia aqui.
      before = await attempts();
      return real(input);
    };
    t.mp.loseCreateResponse({ hidden: 3 });
    await t.subscribe(user).expect(503);
    expect([before, await attempts()]).toEqual([1, 1]);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    await t.remove(user).expect(204);
    expect(t.status('pre_1')).toBe('cancelled');
  });

  it('a resposta se perdeu e a pessoa trocou de e-mail: a exclusão busca sem o filtro e acha a sobra', async () => {
    const t = setup();
    const user = await t.freshUser('sobra-antes@fincontrol.dev');
    const other = await t.withPrevious('sobra-outra@fincontrol.dev');
    t.mp.loseCreateResponse({ hidden: 3 });
    await t.subscribe(user).expect(503);
    t.authAdmin.emails.set(user.id, 'sobra-depois@fincontrol.dev');
    await t.remove(user).expect(204);
    // A de outra conta, que a busca sem filtro também mostra, não é tocada.
    expect([t.status('pre_2'), t.status('pre_1')]).toEqual(['cancelled', 'authorized']);
    expect(await row(other.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
  });

  it('sem as credenciais do Mercado Pago, uma anotada pode continuar viva: a exclusão espera', async () => {
    const t = setup();
    const user = await t.freshUser('sem-credencial@fincontrol.dev');
    await createBillingRepository(testDb).noteCanceled(user.id, 'pre_anotada', FIXED_NOW);
    await expect(t.service({}, { mp: null }).cancelBeforeDelete(user.id)).rejects.toMatchObject({ status: 503 });
    // Quem não tem nenhuma continua saindo direto.
    const free = await t.freshUser('sem-anotada@fincontrol.dev');
    await expect(t.service({}, { mp: null }).cancelBeforeDelete(free.id)).resolves.toBe(false);
  });

  /** O banco recusa apagar o perfil enquanto `run` roda: a exclusão para depois de o login já ter saído. */
  const refusingData = async (run: () => Promise<unknown>) => {
    await testDb.$executeRawUnsafe(`CREATE FUNCTION recusa_apagar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'recusado'; END $$`);
    await testDb.$executeRawUnsafe(`CREATE TRIGGER recusa_apagar BEFORE DELETE ON "profiles" FOR EACH ROW EXECUTE FUNCTION recusa_apagar()`);
    try {
      await run();
    } finally {
      await testDb.$executeRawUnsafe(`DROP TRIGGER recusa_apagar ON "profiles"`);
      await testDb.$executeRawUnsafe(`DROP FUNCTION recusa_apagar()`);
    }
  };

  it('só faltou apagar os dados: a rotina termina com o Mercado Pago fora do ar', async () => {
    const t = setup();
    const user = await t.withPrevious('so-dados@fincontrol.dev');
    t.authAdmin.emails.set(user.id, user.email);
    await refusingData(() => t.remove(user).expect(202));
    expect([t.status('pre_1'), t.authAdmin.deleted]).toEqual(['cancelled', [user.id]]);
    t.mp.setSearchDown(true);
    expect((await t.daily()).body).toMatchObject({ deleted: 1, failed: 0 });
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(0);
  });

  it('o login saiu sem o Mercado Pago ser conferido, por falta de credenciais: quando elas voltam, a rotina confere e cancela a sobra', async () => {
    const t = setup();
    const user = await t.freshUser('credencial-volta@fincontrol.dev');
    t.mp.loseCreateResponse({ hidden: 3 });
    await t.subscribe(user).expect(503);
    expect(t.status('pre_1')).toBe('authorized');
    const without = buildTestApp({ config: { ...config, MP_ACCESS_TOKEN: undefined }, logger: createLogger('silent') });
    await refusingData(() => request(without.app).delete('/api/v1/me').set(user.auth).expect(202));
    expect(without.authAdmin.deleted).toEqual([user.id]);
    // Com o Mercado Pago fora do ar, os dados não saem: a assinatura viva ainda não foi conferida.
    t.mp.setSearchDown(true);
    expect((await t.daily()).body).toMatchObject({ deleted: 0 });
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(1);
    t.mp.setSearchDown(false);
    // No dia seguinte.
    await testDb.deletedUser.update({ where: { id: user.id }, data: { claimedUntil: null, lastAttemptAt: null } });
    expect((await t.daily()).body).toMatchObject({ deleted: 1, failed: 0 });
    expect(t.status('pre_1')).toBe('cancelled');
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(0);
  });

  const noteOf = (id: string) => testDb.billingEvent.findUnique({ where: { id: `preapproval-canceled:${id}` } });

  it('os dados demoram a sair: cada tentativa renova a anotação da assinatura, e a cobrança dela ainda vai para o estorno', async () => {
    const t = setup();
    const user = await t.withPrevious('dados-demoram@fincontrol.dev');
    await refusingData(async () => {
      await t.remove(user).expect(202);
      // Dois dias depois, os dados continuam sem sair.
      await testDb.billingEvent.update({ where: { id: 'preapproval-canceled:pre_1' }, data: { receivedAt: new Date(FIXED_NOW.getTime() - 49 * HOUR) } });
      expect((await t.daily()).body).toMatchObject({ deleted: 0, failed: 1 });
    });
    expect((await noteOf('pre_1'))?.receivedAt).toEqual(FIXED_NOW);
    t.charge('998', 'pre_1');
    await testDb.deletedUser.update({ where: { id: user.id }, data: { claimedUntil: null } });
    expect((await t.daily()).body).toMatchObject({ deleted: 1 });
    await t.daily();
    expect(await held()).toEqual(['charge-held:998']);
  });

  it('a rotina apagou o login e parou nos dados: ela anota, e a rodada seguinte termina com o Mercado Pago fora do ar', async () => {
    const t = setup();
    const user = await t.withPrevious('rotina-dados@fincontrol.dev');
    t.mp.setSearchDown(true);
    await t.remove(user).expect(202);
    t.mp.setSearchDown(false);
    const loginDeleted = () => testDb.billingEvent.count({ where: { id: `login-deleted:${user.id}` } });
    expect(await loginDeleted()).toBe(0);
    await refusingData(async () => expect((await t.daily()).body).toMatchObject({ deleted: 0, failed: 1 }));
    expect([await loginDeleted(), t.status('pre_1'), t.authAdmin.deleted]).toEqual([1, 'cancelled', [user.id]]);
    t.mp.setSearchDown(true);
    await testDb.deletedUser.update({ where: { id: user.id }, data: { claimedUntil: null } });
    expect((await t.daily()).body).toMatchObject({ deleted: 1, failed: 0 });
  });

  it('a exclusão que falhou é tentada na rodada seguinte, no mesmo dia', async () => {
    const t = setup();
    const user = await t.withPrevious('tenta-de-novo@fincontrol.dev');
    t.mp.setSearchDown(true);
    await t.remove(user).expect(202);
    expect((await t.daily()).body).toMatchObject({ failed: 1 });
    const wait = (await testDb.deletedUser.findUniqueOrThrow({ where: { id: user.id } })).claimedUntil!.getTime() - Date.now();
    const { crons } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { crons: { path: string; schedule: string }[] };
    const hours = crons.filter((c) => c.path.endsWith('/cron/subscriptions')).map((c) => Number(c.schedule.split(' ')[1]));
    expect(hours).toHaveLength(2);
    // A Vercel pode atrasar cada rodada em até uma hora.
    const gap = Math.min(hours[1]! - hours[0]!, 24 - (hours[1]! - hours[0]!)) - 1;
    expect(wait).toBeLessThan(gap * HOUR);
  });

  it('a tentativa seguinte não relê as anotadas que já conferiu como canceladas', async () => {
    const t = setup();
    const user = await t.freshUser('nao-rele@fincontrol.dev');
    const repo = createBillingRepository(testDb);
    for (const id of ['pre_a', 'pre_b', 'pre_viva']) {
      t.stray(id, user.id);
      if (id !== 'pre_viva') t.mp.preapprovals.get(id)!.status = 'cancelled';
      await repo.noteCanceled(user.id, id, FIXED_NOW);
    }
    const readIds = () => t.mp.calls.splice(0).filter((c) => c.op === 'getPreapproval').map((c) => c.args[0]);
    const real = t.mp.client.updatePreapproval;
    t.mp.client.updatePreapproval = crash;
    await expect(t.service({}).cancelBeforeDelete(user.id)).rejects.toMatchObject({ status: 503 });
    expect(readIds().sort()).toEqual(['pre_a', 'pre_b']);
    t.mp.client.updatePreapproval = real;
    // A viva, que ninguém conferiu, continua sendo lida quando a busca não a mostra.
    t.mp.hideInSearch('pre_viva', 1);
    expect(await t.service({}).cancelBeforeDelete(user.id)).toBe(true);
    expect([readIds(), t.status('pre_viva')]).toEqual([['pre_viva'], 'cancelled']);
    // Todas conferidas: nem a falta das credenciais segura a exclusão.
    expect(await t.service({}, { mp: null }).cancelBeforeDelete(user.id)).toBe(false);
  });

  it('quem nunca assinou exclui a conta com o Mercado Pago fora do ar, sem nenhuma chamada a ele', async () => {
    const t = setup();
    const user = await t.freshUser('nunca-assinou@fincontrol.dev');
    // O rastro de outra conta não conta.
    const other = await t.withPrevious('outra-assinou@fincontrol.dev');
    const before = [t.mp.calls.length, t.mp.searches()];
    t.mp.setSearchDown(true);
    await t.remove(user).expect(204);
    expect([t.mp.calls.length, t.mp.searches()]).toEqual(before);
    expect(t.authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.profile.findMany({ select: { id: true } })).toEqual([{ id: other.id }]);
  });

  it.each([
    ['tentativa de assinar', (id: string) => ({ id: `subscribe-attempt:${id}`, type: 'subscribe_attempt', resourceId: id })],
    ['Pix', (id: string) => ({ id: `pix-open:${id}`, type: 'pix_open_pro', resourceId: 'ORD1' })],
    ['upgrade', (id: string) => ({ id: `upgrade-open:${id}`, type: 'upgrade_pix_pending', resourceId: 'ORD2' })],
    ['cancelamento anotado', (id: string) => ({ id: 'preapproval-canceled:pre_x', type: 'preapproval_canceled', resourceId: `${id}:pre_x` })],
    ['cobrança para estorno', (id: string) => ({ id: 'charge-held:1', type: 'charge_held', resourceId: `${id}:pre_x` })],
  ])('com rastro de %s e o Mercado Pago fora do ar, a exclusão espera a rotina', async (_what, event) => {
    const t = setup();
    const user = await t.freshUser('rastro@fincontrol.dev');
    await testDb.billingEvent.create({ data: { ...event(user.id), receivedAt: FIXED_NOW } });
    t.mp.setSearchDown(true);
    await t.remove(user).expect(202);
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(1);
  });

  it.each(['buscar', 'cancelar a anterior'])('sem conseguir %s: o pedido é aceito, a conta fica bloqueada, e a rotina cancela tudo e apaga depois', async (what) => {
    const t = setup();
    const user = await replacedAlive(t, 'exclui-falha@fincontrol.dev');
    const real = t.mp.client.updatePreapproval;
    if (what === 'buscar') t.mp.setSearchDown(true);
    else t.mp.client.updatePreapproval = async (id, patch) => (id === 'pre_1' ? crash() : real(id, patch));
    expect((await t.remove(user).expect(202)).body).toMatchObject({ status: 'pending' });
    expect([t.authAdmin.deleted, t.status('pre_1')]).toEqual([[], 'authorized']);
    await request(t.app).get('/api/v1/me').set(user.auth).expect(401);
    // O Mercado Pago continua fora: a rotina tenta, e nada se perde.
    expect((await t.daily()).body).toMatchObject({ deleted: 0, failed: 1 });
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(1);
    t.mp.setSearchDown(false);
    t.mp.client.updatePreapproval = real;
    // No dia seguinte (a espera depois da falha venceu).
    await testDb.deletedUser.update({ where: { id: user.id }, data: { claimedUntil: new Date(0) } });
    expect((await t.daily()).body).toMatchObject({ deleted: 1, failed: 0 });
    expect([t.status('pre_1'), t.status('pre_2')]).toEqual(['cancelled', 'cancelled']);
    expect(t.authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.profile.count({ where: { id: user.id } })).toBe(0);
  });

  it('a ligada a outra conta não é cancelada, mesmo com a referência desta', async () => {
    const t = setup();
    const owner = await t.withPrevious('dona-exclui@fincontrol.dev');
    const other = await t.freshUser('outra-exclui@fincontrol.dev');
    t.mp.preapprovals.get('pre_1')!.externalReference = other.id;
    await testDb.billingEvent.create({ data: { id: `subscribe-attempt:${other.id}`, type: 'subscribe_attempt', resourceId: other.id, receivedAt: FIXED_NOW } });
    await t.remove(other).expect(204);
    expect(t.status('pre_1')).toBe('authorized');
    expect(await row(owner.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
  });

  it('uma anotada que já terminou lá, ou que não existe mais, não impede a exclusão', async () => {
    const t = setup();
    const user = await t.freshUser('exclui-terminada@fincontrol.dev');
    t.stray('pre_fim', user.id);
    t.mp.preapprovals.get('pre_fim')!.status = 'finished';
    t.mp.hideInSearch('pre_fim', 1);
    const repo = createBillingRepository(testDb);
    for (const id of ['pre_fim', 'pre_sumiu']) await repo.noteCanceled(user.id, id, FIXED_NOW);
    await t.remove(user).expect(204);
    expect(t.status('pre_fim')).toBe('finished');
  });
});
