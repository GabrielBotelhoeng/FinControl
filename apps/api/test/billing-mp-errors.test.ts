import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { createLogger } from '../src/infra/logger';
import { MercadoPagoError } from '../src/infra/mercadopago-client';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const REFUSED = 'Cartão recusado. Confira os dados ou use outro cartão.';
const SUBSCRIBE_FAILED = 'Não conseguimos iniciar a assinatura agora, tente de novo em instantes.';
const CARD_FAILED = 'Não conseguimos trocar o cartão agora, tente de novo em instantes.';
const UPGRADE_FAILED = 'Não conseguimos fazer o pagamento agora, tente de novo em instantes.';
const subscribeBody = { plan: 'essential', cycle: 'yearly', cardToken: 'tok', cardLast4: '4242' };
const upgradeBody = { method: 'card', cardToken: 'tok_upgrade', paymentMethodId: 'visa', cardLast4: '4242' };

function setup() {
  const mp = fakeMercadoPago();
  const logger = createLogger('silent');
  const logged = vi.spyOn(logger, 'error');
  const { app } = buildTestApp({ config, mercadoPago: mp.client, logger });
  return { app, mp, logged };
}
type App = ReturnType<typeof setup>['app'];

async function freshUser(app: App, email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  return user;
}

/** Essencial anual ativo no cartão. */
async function activeCard(app: App, email: string) {
  const user = await freshUser(app, email);
  await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(subscribeBody).expect(200);
  await testDb.subscription.update({
    where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + 182 * DAY_MS) },
  });
  return user;
}

describe('4xx do Mercado Pago: só a recusa do cartão diz "Cartão recusado" (QA, E2E)', () => {
  beforeEach(resetDb);

  it.each([
    ['back_url recusado', new MercadoPagoError(400, 'bad_request', 'Invalid value for back_url, must be a valid URL')],
    ['credencial inválida', new MercadoPagoError(401, 'unauthorized', 'invalid access token')],
    ['erro sem código', new MercadoPagoError(400, null)],
  ])('assinar com erro nosso (%s): 503 com a mensagem genérica, a causa no log e o teste não é gasto', async (_name, error) => {
    const { app, mp, logged } = setup();
    const user = await freshUser(app, 'config@fincontrol.dev');
    mp.failWith(error);
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(subscribeBody).expect(503);
    expect(res.body.detail).toBe(SUBSCRIBE_FAILED);
    expect(logged).toHaveBeenCalledWith({ status: error.status, code: error.code, detail: error.detail }, expect.any(String));
    expect(await testDb.subscription.findUnique({ where: { userId: user.id } })).toMatchObject({ status: 'incomplete', providerRef: null });
    expect(await testDb.trialHistory.count()).toBe(0);
  });

  it('assinar com o Mercado Pago fora do ar (500): 503, o motivo no log, o teste não é gasto e a nova tentativa funciona', async () => {
    const { app, mp, logged } = setup();
    const user = await freshUser(app, 'mp500@fincontrol.dev');
    mp.failWith(new MercadoPagoError(500, 'internal_error', 'Internal server error'));
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(subscribeBody).expect(503);
    expect(await testDb.subscription.findUnique({ where: { userId: user.id } })).toMatchObject({ status: 'incomplete', providerRef: null });
    expect(await testDb.trialHistory.count()).toBe(0);
    expect(logged).toHaveBeenCalledWith(
      { status: 500, code: 'internal_error', detail: 'Internal server error', name: 'MercadoPagoError' },
      'falha ao falar com o Mercado Pago',
    );
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(subscribeBody).expect(200);
  });

  it('trocar o cartão com erro nosso: 503 com a mensagem genérica, e o cartão antigo fica', async () => {
    const { app, mp, logged } = setup();
    const user = await activeCard(app, 'trocaconfig@fincontrol.dev');
    mp.failWith(new MercadoPagoError(400, 'bad_request', 'Must provide only one payment method'));
    const res = await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'tok_novo', cardLast4: '1111' }).expect(503);
    expect(res.body.detail).toBe(CARD_FAILED);
    expect(logged).toHaveBeenCalledOnce();
    expect(await testDb.subscription.findUnique({ where: { userId: user.id } })).toMatchObject({ cardLast4: '4242' });
  });

  describe('upgrade', () => {
    const summary = async (app: App, user: Awaited<ReturnType<typeof newUser>>) =>
      (await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200)).body.billing.upgradePayment;

    /** A próxima cobrança falha; as chaves de idempotência usadas ficam em `keys`. */
    function failFirstPayment(mp: ReturnType<typeof fakeMercadoPago>, error: MercadoPagoError) {
      const real = mp.client.createPayment;
      const keys: string[] = [];
      mp.client.createPayment = async (input) => {
        keys.push(input.idempotencyKey);
        if (keys.length === 1) throw error;
        return real(input);
      };
      return keys;
    }

    it('erro nosso: 503 genérico, o resumo também não diz "Cartão recusado", e a próxima tentativa funciona com chave nova', async () => {
      const { app, mp, logged } = setup();
      const user = await activeCard(app, 'upgconfig@fincontrol.dev');
      const keys = failFirstPayment(mp, new MercadoPagoError(400, '2131', 'Cannot infer Payment Method'));
      const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(upgradeBody).expect(503);
      expect(res.body.detail).toBe(UPGRADE_FAILED);
      expect(logged).toHaveBeenCalledWith({ status: 400, code: '2131', detail: 'Cannot infer Payment Method' }, expect.any(String));
      expect(await summary(app, user)).toMatchObject({ method: 'card', status: 'rejected', detail: UPGRADE_FAILED, resumable: false });
      await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(upgradeBody).expect(200);
      expect(new Set(keys).size).toBe(2);
    });

    it('recusa do cartão em 4xx: 422 e o resumo dizem "Cartão recusado"', async () => {
      const { app, mp } = setup();
      const user = await activeCard(app, 'upgrecusa4xx@fincontrol.dev');
      failFirstPayment(mp, new MercadoPagoError(400, 'cc_rejected_insufficient_amount'));
      const res = await request(app).post('/api/v1/billing/upgrade').set(user.auth).send(upgradeBody).expect(422);
      expect(res.body.detail).toBe(REFUSED);
      expect(await summary(app, user)).toMatchObject({ status: 'rejected', detail: REFUSED });
    });
  });
});
