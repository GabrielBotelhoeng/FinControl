import { cardSchema, changePlanSchema, pixSchema, subscribeSchema, upgradeSchema } from '@fincontrol/shared';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authOf, userIdOf } from '../../http/auth';
import { tooManyRequests } from '../../http/problem';
import { parse } from '../../http/validate';
import type { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { BillingService } from './billing.service';

/** Rotas da cobrança da pessoa (sub-projeto 25). Respondem o resumo novo da assinatura, para a web trocar a tela. */
export function billingRouter(service: BillingService, subscriptions: Pick<SubscriptionsService, 'summary'>, opts: { rateLimitEnabled: boolean }): Router {
  const r = Router();
  // Cada chamada cria algo no Mercado Pago: poucas por pessoa.
  r.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      keyGenerator: (_req, res) => userIdOf(res),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: () => !opts.rateLimitEnabled,
      handler: tooManyRequests,
    }),
  );
  r.post('/subscribe', async (req, res) => {
    await service.subscribe(authOf(res), parse(subscribeSchema, req.body));
    res.json(await subscriptions.summary(authOf(res)));
  });
  r.post('/pix', async (req, res) => {
    const out = await service.pix(authOf(res), parse(pixSchema, req.body));
    // Sem QR quando a order já está paga: 200 resolvido (aplicado ou retido), ou 202 com o aviso ainda por aplicar.
    if ('status' in out) res.status(out.status === 'pending' ? 202 : 200).json(out);
    else res.json(out);
  });
  // Sub-projeto 26: a diferença do upgrade Essencial anual -> Pro anual. Pix: o QR; cartão: 200 aplicado ou 202 pendente.
  r.post('/upgrade', async (req, res) => {
    const out = await service.upgrade(authOf(res), parse(upgradeSchema, req.body));
    if (out.kind === 'pix') res.json(out.charge);
    else res.status(out.result.status === 'approved' ? 200 : 202).json(out.result);
  });
  r.post('/change', async (req, res) => {
    await service.change(authOf(res), parse(changePlanSchema, req.body));
    res.json(await subscriptions.summary(authOf(res)));
  });
  r.post('/cancel', async (_req, res) => {
    await service.cancel(authOf(res));
    res.json(await subscriptions.summary(authOf(res)));
  });
  r.post('/card', async (req, res) => {
    await service.card(authOf(res), parse(cardSchema, req.body));
    res.json(await subscriptions.summary(authOf(res)));
  });
  return r;
}

const header = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const value = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

/** `POST /api/v1/billing/webhook`: público, conferido pelo x-signature. O corpo nunca é verdade. */
export function webhookHandler(service: Pick<BillingService, 'notify'>): RequestHandler {
  return async (req, res) => {
    const body = (req.body ?? {}) as { id?: unknown; type?: unknown };
    const result = await service.notify({
      xSignature: header(req.headers['x-signature']),
      xRequestId: header(req.headers['x-request-id']),
      dataId: value(req.query['data.id']),
      type: value(req.query.type) ?? value(body.type),
      eventId: value(body.id),
    });
    res.json({ result });
  };
}
