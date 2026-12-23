import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { createLogger } from '../src/infra/logger';
import type { MpPreapproval } from '../src/infra/mercadopago-client';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

function setup() {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const errors = vi.spyOn(logger, 'error');
  const { app } = buildTestApp({ config, mercadoPago: mp.client, logger });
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
    const p: MpPreapproval = { id, status: 'authorized', externalReference, nextPaymentDate: null, amountCents: 1999, frequencyMonths: 1 };
    mp.preapprovals.set(id, p);
  };
  const live = () => [...mp.preapprovals.values()].filter((p) => p.status === 'authorized').map((p) => p.id);
  return { app, mp, errors, freshUser, subscribe, notify, daily, stray, live };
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

  it('cartão recusado não faz a segunda busca', async () => {
    const t = setup();
    const user = await t.freshUser('recusa@fincontrol.dev');
    t.mp.refuseCard();
    await t.subscribe(user).expect(422);
    expect(t.mp.searches()).toBe(1);
  });

  describe('aviso do Mercado Pago', () => {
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
