import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { createLogger } from '../src/infra/logger';
import { MercadoPagoError, type MpPreapproval } from '../src/infra/mercadopago-client';
import { createBillingRepository } from '../src/modules/billing/billing.repository';
import { createBillingService } from '../src/modules/billing/billing.service';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

function setup(overrides: Partial<typeof config> = {}) {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const errors = vi.spyOn(logger, 'error');
  const warns = vi.spyOn(logger, 'warn');
  const { app } = buildTestApp({ config: { ...config, ...overrides }, mercadoPago: mp.client, logger });
  const freshUser = async (email: string) => {
    const user = await newUser({ email });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    return user;
  };
  const subscribe = (user: Awaited<ReturnType<typeof newUser>>, body: object = card) => request(app).post('/api/v1/billing/subscribe').set(user.auth).send(body);
  const notify = (type: string, dataId: string) =>
    request(app).post(`/api/v1/billing/webhook?data.id=${dataId}&type=${type}`).set(signWebhook(dataId, { now: FIXED_NOW })).send({ id: `ev-${type}-${dataId}`, type, data: { id: dataId } });
  const daily = () => request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` });
  /** Uma assinatura viva no Mercado Pago que a API não conhece. */
  const stray = (id: string, externalReference: string | null) => {
    const p: MpPreapproval = { id, status: 'authorized', externalReference, nextPaymentDate: null, startDate: null, amountCents: 1999, frequencyMonths: 1 };
    mp.preapprovals.set(id, p);
    return p;
  };
  const live = () => [...mp.preapprovals.values()].filter((p) => p.status === 'authorized').map((p) => p.id);
  return { app, mp, errors, warns, freshUser, subscribe, notify, daily, stray, live };
}

describe('nunca duas assinaturas da mesma pessoa no Mercado Pago', () => {
  beforeEach(resetDb);

  it('a resposta se perdeu, mas a assinatura foi criada: é achada, gravada e só há uma', async () => {
    const t = setup();
    const user = await t.freshUser('perdida@fincontrol.dev');
    t.stray('pre_outra', randomUUID());
    t.mp.loseCreateResponse();
    await t.subscribe(user).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', plan: 'pro', providerRef: 'pre_1', cardLast4: '4242' });
    expect(t.live()).toEqual(['pre_outra', 'pre_1']);
  });

  it('a busca demora a mostrar a assinatura: procura de novo e a grava', async () => {
    const t = setup();
    const user = await t.freshUser('demora@fincontrol.dev');
    t.mp.loseCreateResponse({ hidden: 2 });
    await t.subscribe(user).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_1' });
    expect(t.live()).toEqual(['pre_1']);
  });

  it('a busca ainda mostra como viva uma já cancelada: ela nunca é reaproveitada', async () => {
    const t = setup();
    const user = await t.freshUser('velha@fincontrol.dev');
    t.stray('pre_velha', user.id);
    t.mp.keepInSearch('pre_velha');
    const real = t.mp.client.createPreapproval;
    t.mp.client.createPreapproval = async () => {
      throw new Error('rede');
    };
    await t.subscribe(user).expect(503);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    t.mp.client.createPreapproval = real;
    await t.subscribe(user).expect(200);
    expect(t.live()).toEqual(['pre_1']);
    expect((await t.daily().expect(200)).body.strays).toEqual({ canceled: 0, unknown: 0, failed: 0 });
  });

  it('a assinatura só aparece depois de todas as buscas: 503, e a nova tentativa cancela a antiga antes de criar outra', async () => {
    const t = setup();
    const user = await t.freshUser('atrasada@fincontrol.dev');
    t.mp.loseCreateResponse({ hidden: 3 });
    await t.subscribe(user).expect(503);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    await t.subscribe(user, { ...card, plan: 'essential' }).expect(200);
    expect(await row(user.id)).toMatchObject({ plan: 'essential', providerRef: 'pre_2' });
    expect(t.live()).toEqual(['pre_2']);
    expect(t.mp.calls.map((c) => c.op)).toEqual(['createPreapproval', 'updatePreapproval', 'createPreapproval']);
  });

  it('Mercado Pago fora do ar sem criar nada: 503, e a nova tentativa cria uma só', async () => {
    const t = setup();
    const user = await t.freshUser('fora@fincontrol.dev');
    t.mp.goDown();
    await t.subscribe(user).expect(503);
    expect(t.mp.searches()).toBe(4);
    await t.subscribe(user).expect(200);
    expect(t.live()).toEqual(['pre_1']);
  });

  it('sem conseguir buscar, ou sem conseguir cancelar a que sobrou, nada é criado', async () => {
    const t = setup();
    const user = await t.freshUser('sembusca@fincontrol.dev');
    t.mp.setSearchDown(true);
    await t.subscribe(user).expect(503);
    t.mp.setSearchDown(false);
    t.stray('pre_velha', user.id);
    t.mp.goDown();
    await t.subscribe(user).expect(503);
    expect(t.mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(0);
    expect(await testDb.trialHistory.count()).toBe(0);
  });

  it.each(['a busca falha', 'cancelar uma sobra falha'])('assinar de novo com a anterior ainda viva, e %s: 503, e a anterior continua valendo', async (what) => {
    const t = setup();
    const user = await t.freshUser('duas-fora@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await t.subscribe(user).expect(200);
    if (what === 'a busca falha') t.mp.setSearchDown(true);
    else {
      t.stray('pre_sobra', user.id);
      const real = t.mp.client.updatePreapproval;
      t.mp.client.updatePreapproval = async (id, patch) => {
        if (id === 'pre_sobra') throw new Error('rede');
        return real(id, patch);
      };
    }
    await t.subscribe(user, { ...card, plan: 'essential' }).expect(503);
    expect(t.live()).toContain('pre_1');
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    expect(t.mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(1);
  });

  it('a sobra cancelada pela tentativa seguinte já tinha cobrado: a cobrança vai para o estorno', async () => {
    const t = setup();
    const user = await t.freshUser('seguinte-cobrou@fincontrol.dev');
    t.stray('pre_sobra', user.id);
    t.mp.authorized.set('970', { id: '970', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
    t.mp.authorized.set('971', { id: '971', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'rejected', amountCents: 1999 });
    await t.subscribe(user).expect(200);
    expect(t.live()).toEqual(['pre_1']);
    expect(await testDb.billingEvent.findMany({ where: { type: 'charge_held' } })).toEqual([expect.objectContaining({ id: 'charge-held:970', resourceId: `${user.id}:pre_sobra` })]);
  });

  it('a sobra foi cancelada, mas o cartão novo foi recusado: a cobrança dela fica registrada mesmo assim', async () => {
    const t = setup();
    const user = await t.freshUser('seguinte-recusa@fincontrol.dev');
    t.stray('pre_sobra', user.id);
    t.mp.authorized.set('972', { id: '972', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
    t.mp.client.createPreapproval = async () => {
      throw new MercadoPagoError(400, 'cc_rejected_other_reason');
    };
    await t.subscribe(user).expect(422);
    expect(await testDb.billingEvent.count({ where: { id: 'charge-held:972' } })).toBe(1);
  });

  it('sem conseguir ler as cobranças da sobra, assinar dá certo, e o log manda conferir no painel', async () => {
    const t = setup();
    const user = await t.freshUser('seguinte-semlista@fincontrol.dev');
    t.stray('pre_sobra', user.id);
    t.mp.setChargesDown(true);
    await t.subscribe(user).expect(200);
    expect(t.live()).toEqual(['pre_1']);
    expect(t.errors).toHaveBeenCalledWith(expect.objectContaining({ userId: user.id, preapprovalId: 'pre_sobra' }), expect.stringContaining('painel'));
  });

  it('cartão recusado não faz a segunda busca', async () => {
    const t = setup();
    const user = await t.freshUser('recusa@fincontrol.dev');
    t.mp.refuseCard();
    await t.subscribe(user).expect(422);
    expect(t.mp.searches()).toBe(1);
  });

  it('assinatura desta referência, mas ligada a OUTRA conta, não é cancelada ao assinar', async () => {
    const t = setup();
    const owner = await t.freshUser('dona-assina@fincontrol.dev');
    const other = await t.freshUser('outra-assina@fincontrol.dev');
    await t.subscribe(owner).expect(200);
    t.mp.preapprovals.get('pre_1')!.externalReference = other.id;
    t.mp.payers.set('pre_1', 'outra-assina@fincontrol.dev');
    await t.subscribe(other).expect(200);
    expect(t.live()).toEqual(['pre_1', 'pre_2']);
    expect(await row(owner.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    expect(await row(other.id)).toMatchObject({ providerRef: 'pre_2' });
  });

  it('resposta perdida: uma assinatura ligada a OUTRA conta nunca é gravada nesta, mesmo com a referência e o início iguais', async () => {
    const t = setup();
    const owner = await t.freshUser('dona-procura@fincontrol.dev');
    const other = await t.freshUser('outra-procura@fincontrol.dev');
    await t.subscribe(owner).expect(200);
    t.mp.preapprovals.get('pre_1')!.externalReference = other.id;
    t.mp.payers.set('pre_1', 'outra-procura@fincontrol.dev');
    t.mp.hideInSearch('pre_1', 1);
    t.mp.client.createPreapproval = async () => {
      throw new Error('rede');
    };
    await t.subscribe(other).expect(503);
    expect(await row(other.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    expect(await row(owner.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    expect(t.live()).toEqual(['pre_1']);
  });

  it.each([
    ['com teste', false, new Date(FIXED_NOW.getTime() + 7 * 86_400_000 - 10_000)],
    ['cobrada na hora', true, new Date(FIXED_NOW.getTime() - 10_000)],
  ])('a de outra tentativa (%s), com o mesmo preço, que só aparece agora, nunca é adotada', async (_name, tested, startDate) => {
    const t = setup();
    const user = await t.freshUser('tentativa@fincontrol.dev');
    if (tested) await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    t.stray('pre_antiga', user.id).startDate = startDate;
    t.mp.hideInSearch('pre_antiga', 1);
    const real = t.mp.client.createPreapproval;
    t.mp.client.createPreapproval = async () => {
      throw new Error('rede');
    };
    await t.subscribe(user).expect(503);
    expect((await row(user.id))?.providerRef).toBeNull();
    t.mp.client.createPreapproval = real;
    await t.subscribe(user).expect(200);
    expect(t.live()).toEqual(['pre_1']);
  });

  it('cobrada na hora, com a resposta perdida: a desta tentativa é adotada', async () => {
    const t = setup();
    const user = await t.freshUser('na-hora@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    t.mp.loseCreateResponse();
    await t.subscribe(user).expect(200);
    expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1' });
  });

  it('a busca ao assinar usa o e-mail do pagador, em minúsculas como na criação; a da rotina diária, não', async () => {
    const t = setup();
    const user = await t.freshUser('Maiuscula@FinControl.dev');
    t.mp.loseCreateResponse();
    await t.subscribe(user).expect(200);
    expect(t.mp.calls.find((c) => c.op === 'createPreapproval')!.args[0]).toMatchObject({ payerEmail: 'maiuscula@fincontrol.dev' });
    expect(t.mp.searchEmails).toEqual(['maiuscula@fincontrol.dev', 'maiuscula@fincontrol.dev']);
    await t.daily().expect(200);
    expect(t.mp.searchEmails.at(-1)).toBeNull();
  });

  describe('montada direto, sem a rota', () => {
    const service = (mp: ReturnType<typeof fakeMercadoPago>, extra: { subscribeTimeoutMs?: number; recoverDelaysMs?: number[]; repo?: Partial<ReturnType<typeof createBillingRepository>> } = {}) =>
      createBillingService({
        repo: { ...createBillingRepository(testDb), ...extra.repo }, mp: mp.client, clock: () => FIXED_NOW, logger: createLogger('silent'), webOrigin: 'https://app.dev',
        testPayerEmail: null, webhookSecret: WEBHOOK_SECRET, enforced: true, recoverDelaysMs: extra.recoverDelaysMs ?? [0], subscribeTimeoutMs: extra.subscribeTimeoutMs,
      });

    it('perto do limite da trava: 503 sem criar nada no Mercado Pago, e o teste continua livre', async () => {
      const t = setup();
      const user = await t.freshUser('limite@fincontrol.dev');
      t.stray('pre_velha', user.id);
      t.mp.slowUpdate(400);
      const claims = { userId: user.id, email: 'limite@fincontrol.dev', isAnonymous: false };
      // Sobram 300 ms além da reserva da criação, e só cancelar a antiga leva 400.
      const run = service(t.mp, { subscribeTimeoutMs: 50_300 }).subscribe(claims as never, card as never);
      await expect(run).rejects.toMatchObject({ status: 503 });
      expect(t.mp.calls.map((c) => c.op)).toEqual(['updatePreapproval']);
      expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
      expect(await testDb.trialHistory.count()).toBe(0);
    });

    it('sem tempo para criar a nova: 503, e a anterior continua valendo', async () => {
      const t = setup();
      const user = await t.freshUser('sem-tempo@fincontrol.dev');
      await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
      await t.subscribe(user).expect(200);
      await expect(service(t.mp, { subscribeTimeoutMs: 49_000 }).subscribe(claimsOf(user, 'sem-tempo@fincontrol.dev'), card as never)).rejects.toMatchObject({ status: 503 });
      expect(t.live()).toEqual(['pre_1']);
      expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    });

    const claimsOf = (user: { id: string }, email: string) => ({ userId: user.id, email, isAnonymous: false }) as never;

    it.each(['a busca', 'a leitura pelo id'])('a procura da resposta perdida para antes de a trava cair, mesmo com %s sem responder', async (what) => {
      const t = setup();
      const email = 'procura-lenta@fincontrol.dev';
      let reads = 0;
      const user = await t.freshUser(email);
      const realNow = Date.now;
      const now = vi.spyOn(Date, 'now');
      t.mp.client.createPreapproval = async () => {
        // A criação consumiu quase todo o limite de 90 s: restam 2,3 s, e a busca (ou a leitura) nunca responde.
        now.mockImplementation(() => realNow() + 87_700);
        if (what === 'a busca') t.mp.client.listLivePreapprovals = () => new Promise(() => {});
        else {
          t.stray('pre_perdida', user.id);
          t.mp.client.getPreapproval = () => {
            reads += 1;
            return new Promise(() => {});
          };
        }
        throw new Error('rede');
      };
      try {
        const run = service(t.mp).subscribe(claimsOf(user, email), card as never);
        await expect(run).rejects.toMatchObject({ status: 503 });
      } finally {
        now.mockRestore();
      }
      expect(reads).toBe(what === 'a busca' ? 0 : 1);
      expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
      expect(await testDb.trialHistory.count()).toBe(0);
    });

    it('a trava caiu durante a procura e a pessoa assinou de novo: a assinatura nova não é adotada nem cancelada', async () => {
      const t = setup();
      const email = 'trava-caiu@fincontrol.dev';
      const user = await t.freshUser(email);
      const real = createBillingRepository(testDb);
      // A trava da primeira tentativa cai em 300 ms, no meio da espera de 1,5 s da procura.
      const withAccount: typeof real.withAccount = (id, fn, opts) => real.withAccount(id, fn, opts?.timeoutMs ? { timeoutMs: 300 } : opts);
      t.mp.loseCreateResponse({ hidden: 99 });
      const first = service(t.mp, { repo: { withAccount }, recoverDelaysMs: [1_500] }).subscribe(claimsOf(user, email), card as never).catch((e: unknown) => e);
      await vi.waitFor(() => expect(t.mp.preapprovals.has('pre_1')).toBe(true));
      // Daqui em diante, só a procura antiga lê uma assinatura pelo id.
      const realGet = t.mp.client.getPreapproval;
      const readByOld: string[] = [];
      t.mp.client.getPreapproval = async (id) => {
        readByOld.push(id);
        return realGet(id);
      };
      await service(t.mp).subscribe(claimsOf(user, email), card as never);
      expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_2' });
      expect(readByOld).toEqual([]);
      expect(await first).toBeInstanceOf(Error);
      // A procura antiga chegou a ver a assinatura nova, e terminou: sem isto, o teste passaria antes de ela rodar.
      expect(readByOld).toContain('pre_2');
      expect(t.live()).toContain('pre_2');
      expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_2', canceledAt: null });
    });

    it('gravou, mas a confirmação do banco se perdeu: a assinatura já ligada à conta não é cancelada', async () => {
      const t = setup();
      const email = 'confirmacao@fincontrol.dev';
      const user = await t.freshUser(email);
      const real = createBillingRepository(testDb);
      const withAccount: typeof real.withAccount = async (id, fn, opts) => {
        const done = await real.withAccount(id, fn, opts);
        if (opts?.timeoutMs) throw new Error('conexão perdida depois do commit');
        return done;
      };
      await expect(service(t.mp, { repo: { withAccount } }).subscribe(claimsOf(user, email), card as never)).rejects.toThrow('conexão perdida');
      expect(t.live()).toEqual(['pre_1']);
      expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_1', canceledAt: null });
    });

    it('sob a trava, confere a ligação na mesma transação, sem pedir outra conexão', async () => {
      const t = setup();
      const user = await t.freshUser('mesma-tx@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      const isLinked = vi.fn(async () => false);
      const sign = signWebhook('pre_sobra', { now: FIXED_NOW });
      await service(t.mp, { repo: { isLinked } }).notify({ xSignature: sign['x-signature'], xRequestId: sign['x-request-id'], dataId: 'pre_sobra', type: 'subscription_preapproval', eventId: 'ev-tx' });
      expect(t.live()).toEqual([]);
      expect(isLinked).not.toHaveBeenCalled();
    });
  });

  describe('aviso do Mercado Pago', () => {
    it.each(['trocou de forma de pagamento', 'excluiu a conta'])('aviso repetido de uma cobrança já aplicada, e a pessoa %s: não vai para estorno', async (what) => {
      const t = setup();
      const user = await t.freshUser('repetido@fincontrol.dev');
      await t.subscribe(user).expect(200);
      t.mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_authorized_payment', '900').expect(200);
      expect(await testDb.billingEvent.count({ where: { id: 'charge-applied:900' } })).toBe(1);
      if (what === 'excluiu a conta') await testDb.deletedUser.create({ data: { id: user.id } });
      else await testDb.subscription.update({ where: { userId: user.id }, data: { providerRef: 'ORD9', paymentMethod: 'pix' } });
      await request(t.app).post('/api/v1/billing/webhook?data.id=900&type=subscription_authorized_payment').set(signWebhook('900', { now: FIXED_NOW }))
        .send({ id: 'ev-outro', type: 'subscription_authorized_payment', data: { id: '900' } }).expect(200);
      expect(await testDb.billingEvent.count({ where: { type: 'charge_held' } })).toBe(0);
      expect(t.errors).not.toHaveBeenCalled();
    });

    it('assinatura viva que não é a da conta é cancelada; a certa fica', async () => {
      const t = setup();
      const user = await t.freshUser('aviso@fincontrol.dev');
      await t.subscribe(user).expect(200);
      t.stray('pre_sobra', user.id);
      await t.notify('subscription_preapproval', 'pre_sobra').expect(200);
      await t.notify('subscription_preapproval', 'pre_1').expect(200);
      expect(t.live()).toEqual(['pre_1']);
      expect(await row(user.id)).toMatchObject({ providerRef: 'pre_1', canceledAt: null });
    });

    it('a sobra cancelada pelo aviso da assinatura já tinha cobrado: a cobrança vai para o estorno', async () => {
      const t = setup();
      const user = await t.freshUser('aviso-cobrou@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      t.mp.authorized.set('973', { id: '973', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_preapproval', 'pre_sobra').expect(200);
      expect(t.live()).toEqual([]);
      expect(await testDb.billingEvent.findUnique({ where: { id: 'charge-held:973' } })).toMatchObject({ type: 'charge_held', resourceId: `${user.id}:pre_sobra` });
    });

    it('a sobra cancelada pelo aviso de uma cobrança tinha outra, sem aviso: as duas vão para o estorno, cada uma com um log só', async () => {
      const t = setup();
      const user = await t.freshUser('aviso-duas@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      for (const id of ['974', '975']) t.mp.authorized.set(id, { id, preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_authorized_payment', '974').expect(200);
      expect((await testDb.billingEvent.findMany({ where: { type: 'charge_held' }, orderBy: { id: 'asc' } })).map((e) => e.id)).toEqual(['charge-held:974', 'charge-held:975']);
      expect(t.errors).toHaveBeenCalledTimes(2);
    });

    it('a cobrança chegou durante uma exclusão de conta que falhou, e outro aviso a aplicou: ela sai da lista de estorno', async () => {
      const t = setup();
      const user = await t.freshUser('exclusao-falhou@fincontrol.dev');
      await t.subscribe(user).expect(200);
      t.mp.authorized.set('976', { id: '976', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await testDb.deletedUser.create({ data: { id: user.id } });
      await t.notify('subscription_authorized_payment', '976').expect(200);
      expect(await testDb.billingEvent.count({ where: { id: 'charge-held:976' } })).toBe(1);
      await testDb.billingEvent.create({ data: { id: 'charge-held:999', type: 'charge_held', resourceId: 'outra', receivedAt: FIXED_NOW, processedAt: FIXED_NOW } });
      await testDb.deletedUser.delete({ where: { id: user.id } });
      await request(t.app).post('/api/v1/billing/webhook?data.id=976&type=subscription_authorized_payment').set(signWebhook('976', { now: FIXED_NOW }))
        .send({ id: 'ev-segundo', type: 'subscription_authorized_payment', data: { id: '976' } }).expect(200);
      expect(await row(user.id)).toMatchObject({ status: 'active' });
      expect(await testDb.billingEvent.count({ where: { id: 'charge-applied:976' } })).toBe(1);
      // Só a dela sai; a de outra cobrança fica.
      expect((await testDb.billingEvent.findMany({ where: { type: 'charge_held' } })).map((e) => e.id)).toEqual(['charge-held:999']);
    });

    it('a que sobrou já cobrou: cancelada, e a cobrança fica em billing_events para o estorno, uma vez só', async () => {
      const t = setup();
      const user = await t.freshUser('cobrou@fincontrol.dev');
      await t.subscribe(user).expect(200);
      t.stray('pre_sobra', user.id);
      t.mp.authorized.set('950', { id: '950', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_authorized_payment', '950').expect(200);
      expect(t.live()).toEqual(['pre_1']);
      expect(await testDb.billingEvent.findUnique({ where: { id: 'charge-held:950' } })).toMatchObject({ type: 'charge_held', resourceId: `${user.id}:pre_sobra`, processedAt: FIXED_NOW });
      expect(t.errors).toHaveBeenCalledWith({ chargeId: '950', userId: user.id, preapprovalId: 'pre_sobra' }, expect.stringContaining('charge-held'));
      expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_1' });
    });

    it.each(['de uma conta desconhecida', 'ligada a outra conta'])('cobrança de uma assinatura %s: só o log, sem registro para estorno nem cancelamento', async (what) => {
      const t = setup();
      const owner = await t.freshUser('dona-cobranca@fincontrol.dev');
      const other = await t.freshUser('outra-cobranca@fincontrol.dev');
      await t.subscribe(owner).expect(200);
      t.mp.preapprovals.get('pre_1')!.externalReference = what === 'ligada a outra conta' ? other.id : owner.id;
      t.stray('pre_fora', randomUUID());
      const preapprovalId = what === 'ligada a outra conta' ? 'pre_1' : 'pre_fora';
      t.mp.authorized.set('952', { id: '952', preapprovalId, status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_authorized_payment', '952').expect(200);
      expect(await testDb.billingEvent.count({ where: { type: 'charge_held' } })).toBe(0);
      expect(t.warns).toHaveBeenCalledWith(expect.objectContaining({ chargeId: '952', preapprovalId }), expect.stringContaining('não é a da conta'));
      expect(t.live()).toEqual(['pre_1', 'pre_fora']);
    });

    it('cobrança da sobra de uma conta já excluída: vai para o estorno, e a sobra é cancelada', async () => {
      const t = setup();
      const deleted = randomUUID();
      await testDb.deletedUser.create({ data: { id: deleted } });
      t.stray('pre_excluida', deleted);
      t.mp.authorized.set('953', { id: '953', preapprovalId: 'pre_excluida', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      await t.notify('subscription_authorized_payment', '953').expect(200);
      expect(await testDb.billingEvent.count({ where: { id: 'charge-held:953' } })).toBe(1);
      expect(t.live()).toEqual([]);
    });

    it('se o cancelamento falhar, o aviso dá 500 para voltar, e a cobrança já está registrada', async () => {
      const t = setup();
      const user = await t.freshUser('volta@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      t.mp.authorized.set('951', { id: '951', preapprovalId: 'pre_sobra', status: 'processed', paymentStatus: 'approved', amountCents: 1999 });
      const real = t.mp.client.updatePreapproval;
      t.mp.client.updatePreapproval = async () => {
        throw new Error('rede');
      };
      await t.notify('subscription_authorized_payment', '951').expect(500);
      expect(await testDb.billingEvent.count({ where: { id: 'charge-held:951' } })).toBe(1);
      t.mp.client.updatePreapproval = real;
      await t.notify('subscription_authorized_payment', '951').expect(200);
      expect(t.live()).toEqual([]);
    });
  });

  describe('rotina diária', () => {
    it('cancela a que sobrou de conta viva ou excluída; não toca na ligada, na de conta desconhecida nem na sem referência', async () => {
      const t = setup();
      const user = await t.freshUser('diaria@fincontrol.dev');
      await t.subscribe(user).expect(200);
      const deleted = randomUUID();
      await testDb.deletedUser.create({ data: { id: deleted } });
      t.stray('pre_sobra', user.id);
      t.stray('pre_excluida', deleted);
      t.stray('pre_desconhecida', randomUUID());
      t.stray('pre_semref', null);
      t.stray('pre_deoutro', 'pedido-123');
      const res = await t.daily().expect(200);
      expect(res.body.strays).toEqual({ canceled: 2, unknown: 3, failed: 0 });
      expect(t.live()).toEqual(['pre_1', 'pre_desconhecida', 'pre_semref', 'pre_deoutro']);
    });

    it('a sobra cancelada já tinha cobrado: só a cobrança aprovada, e não aplicada, vai para o estorno', async () => {
      const t = setup();
      const user = await t.freshUser('diaria-cobrou@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      const charge = { preapprovalId: 'pre_sobra', status: 'processed', amountCents: 1999 };
      t.mp.authorized.set('960', { ...charge, id: '960', paymentStatus: 'approved' });
      t.mp.authorized.set('961', { ...charge, id: '961', paymentStatus: 'rejected' });
      t.mp.authorized.set('962', { ...charge, id: '962', paymentStatus: 'approved' });
      await testDb.billingEvent.create({ data: { id: 'charge-applied:962', type: 'charge_applied', resourceId: '962', receivedAt: FIXED_NOW, processedAt: FIXED_NOW } });
      expect((await t.daily().expect(200)).body.strays).toEqual({ canceled: 1, unknown: 0, failed: 0 });
      expect(await testDb.billingEvent.findMany({ where: { type: 'charge_held' } })).toEqual([expect.objectContaining({ id: 'charge-held:960', resourceId: `${user.id}:pre_sobra` })]);
      expect(t.errors).toHaveBeenCalledWith({ chargeId: '960', userId: user.id, preapprovalId: 'pre_sobra' }, expect.stringContaining('charge-held'));
    });

    it('sem conseguir ler as cobranças da sobra: ela é cancelada mesmo assim, e o log manda conferir no painel', async () => {
      const t = setup();
      const user = await t.freshUser('diaria-semlista@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      t.mp.setChargesDown(true);
      expect((await t.daily().expect(200)).body.strays).toEqual({ canceled: 1, unknown: 0, failed: 1 });
      expect(t.live()).toEqual([]);
      expect(t.errors).toHaveBeenCalledWith(expect.objectContaining({ userId: user.id, preapprovalId: 'pre_sobra' }), expect.stringContaining('painel'));
    });

    it('com BILLING_ENFORCED desligado, as sobras também são canceladas', async () => {
      const t = setup({ BILLING_ENFORCED: false });
      const user = await t.freshUser('desligada@fincontrol.dev');
      t.stray('pre_sobra', user.id);
      expect((await t.daily().expect(200)).body).toMatchObject({ enforced: false, strays: { canceled: 1, unknown: 0, failed: 0 } });
      expect(t.live()).toEqual([]);
    });

    it('assinatura ligada a outra conta nunca é cancelada, mesmo com a referência trocada', async () => {
      const t = setup();
      const owner = await t.freshUser('dona@fincontrol.dev');
      const other = await t.freshUser('outra@fincontrol.dev');
      await t.subscribe(owner).expect(200);
      t.mp.preapprovals.get('pre_1')!.externalReference = other.id;
      expect((await t.daily().expect(200)).body.strays).toEqual({ canceled: 0, unknown: 0, failed: 0 });
      expect(t.live()).toEqual(['pre_1']);
    });

    it('criação em andamento não é cancelada', async () => {
      const t = setup();
      const user = await t.freshUser('andamento@fincontrol.dev');
      const real = t.mp.client.createPreapproval;
      let running: Promise<{ body: { strays: unknown } }> | undefined;
      t.mp.client.createPreapproval = async (input) => {
        const pre = await real(input);
        // A rotina lista a assinatura recém-criada antes de a API gravá-la, e espera a trava da conta.
        running = t.daily().then((r) => r as { body: { strays: unknown } });
        await vi.waitFor(() => expect(t.mp.searches()).toBe(2));
        return pre;
      };
      await t.subscribe(user).expect(200);
      expect((await running!).body.strays).toEqual({ canceled: 0, unknown: 0, failed: 0 });
      expect(t.live()).toEqual(['pre_1']);
    });

    it('busca fora do ar: a rotina termina e conta a falha', async () => {
      const t = setup();
      t.mp.setSearchDown(true);
      expect((await t.daily().expect(200)).body).toMatchObject({ enforced: true, strays: { canceled: 0, unknown: 0, failed: 1 } });
    });
  });
});
