import { Router } from 'express';
import { authOf } from '../../http/auth';
import type { SubscriptionsService } from './subscriptions.service';

export function subscriptionRouter(service: Pick<SubscriptionsService, 'summary'>): Router {
  const r = Router();
  r.get('/', async (_req, res) => {
    res.json(await service.summary(authOf(res)));
  });
  return r;
}
