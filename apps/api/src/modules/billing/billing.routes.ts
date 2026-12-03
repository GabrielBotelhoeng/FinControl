import { cardSchema, changePlanSchema, pixSchema, subscribeSchema } from '@fincontrol/shared';
import { Router } from 'express';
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
    res.json(await service.pix(authOf(res), parse(pixSchema, req.body)));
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
