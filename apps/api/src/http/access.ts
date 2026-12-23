import { PLAN_REQUIRED, SUBSCRIPTION_EXPIRED, type EffectivePlan } from '@fincontrol/shared';
import type { RequestHandler, Response } from 'express';
import type { Access, SubscriptionsService } from '../modules/subscriptions/subscriptions.service';
import { authOf } from './auth';
import { PaymentRequiredError } from './errors';

/**
 * O que a conta bloqueada ainda faz (P4, LGPD): ver o perfil e a assinatura, baixar os dados, excluir a conta e
 * pagar (sub-projeto 25: as rotas de pagamento são a saída do bloqueio). E desligar os avisos deste aparelho: a saída
 * da conta apaga a inscrição, para quem entrar depois não receber os avisos dela.
 */
function openWhenBlocked(method: string, path: string): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (p === '/me') return method === 'GET' || method === 'DELETE';
  if (p.startsWith('/billing/')) return method === 'POST';
  if (p === '/push/unsubscribe') return method === 'POST';
  return (p === '/me/subscription' || p === '/me/export') && method === 'GET';
}

/** Depois do provisionamento, em todas as rotas autenticadas: calcula o plano e barra a conta bloqueada (402). */
export function requireActive(service: Pick<SubscriptionsService, 'access'>): RequestHandler {
  return async (req, res, next) => {
    const access = await service.access(authOf(res));
    res.locals.access = access;
    if (access.plan === 'blocked' && !openWhenBlocked(req.method, req.path)) {
      throw new PaymentRequiredError('Sua assinatura terminou. Escolha um plano para continuar usando o FinControl.', {
        code: SUBSCRIPTION_EXPIRED,
        deleteAt: access.deleteAt?.toISOString() ?? null,
      });
    }
    next();
  };
}

export function planOf(res: Response): EffectivePlan {
  const access = res.locals.access as Access | undefined;
  // Sem o `requireActive` antes, é erro de montagem: falha alto em vez de liberar o Pro.
  if (!access) throw new Error('requireActive precisa rodar antes desta rota');
  return access.plan;
}

/** Rotas do Pro (P2): o Essencial recebe 402 com o plano que libera. */
export const requirePro: RequestHandler = (_req, res, next) => {
  if (planOf(res) !== 'pro') throw new PaymentRequiredError('Este recurso faz parte do plano Pro.', { code: PLAN_REQUIRED, plan: 'pro' });
  next();
};
