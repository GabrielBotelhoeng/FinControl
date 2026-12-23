import cors from 'cors';
import express, { Router, type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { webhookHandler } from '../modules/billing/billing.routes';
import { cronRouter } from '../modules/demo/cron.routes';
import { requireActive } from './access';
import { authOf, requireAuth } from './auth';
import { buildContainer } from './container';
import type { AppDeps } from './deps';
import { errorHandler, notFoundHandler, tooManyRequests } from './problem';
import { requestLogger } from './request-logger';
import { registerRoutes } from './routes';

export type { AppDeps } from './deps';

export const API_VERSION = '0.1.0';

/** E-014: por quanto tempo o navegador guarda a resposta do OPTIONS de cada endereço. 2 horas é o teto do Chrome. */
const PREFLIGHT_CACHE_SECONDS = 7200;

type OriginCheck = (origin: string | undefined, done: (err: Error | null, allow?: boolean) => void) => void;

/** A origem principal é exata; os previews casam com a regex inteira (ancorada), nunca por prefixo. */
function allowedOrigin(config: AppDeps['config']): OriginCheck {
  const preview = config.WEB_PREVIEW_ORIGIN_PATTERN ? new RegExp(`^(?:${config.WEB_PREVIEW_ORIGIN_PATTERN})$`) : null;
  return (origin, done) => {
    done(null, origin === config.WEB_ORIGIN || (origin !== undefined && preview !== null && preview.test(origin)));
  };
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  const container = buildContainer(deps);

  app.disable('x-powered-by');
  // Atrás do proxy da Vercel (um salto): o IP real vem em X-Forwarded-For; sem isso o rate limit seria global.
  app.set('trust proxy', 1);
  app.use(requestLogger(deps.logger));
  app.use(helmet());
  app.use(cors({ origin: allowedOrigin(deps.config), maxAge: PREFLIGHT_CACHE_SECONDS }));
  // A importação de extrato manda até 1.000 linhas (sub-projeto 9, I4); o resto da API fica em 100 KB.
  app.use('/api/v1/imports', express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '100kb' }));
  // Sub-projeto 25 (M9): avisos do Mercado Pago, sem login e sem o rate limit; o x-signature é a autenticação.
  app.post('/api/v1/billing/webhook', webhookHandler(container.billing));
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 300,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: () => deps.config.NODE_ENV === 'test',
      handler: tooManyRequests,
    }),
  );

  app.get('/api/v1/health', (_req, res) => {
    res.json({ status: 'ok', version: API_VERSION });
  });

  app.use('/api/v1/internal/cron', cronRouter({ secret: deps.config.CRON_SECRET, demo: container.demo, bankRates: container.bankRates, notifications: container.notifications, push: container.push, subscriptions: container.subscriptions, billing: container.billing }));

  const api = Router();
  api.use(requireAuth(deps.verifier));
  api.use(async (_req, res, next) => {
    await container.provisioner.ensure(authOf(res));
    next();
  });
  // Sub-projeto 24: plano efetivo e bloqueio (com BILLING_ENFORCED desligada, não consulta nada e libera tudo).
  api.use(requireActive(container.subscriptions));
  registerRoutes(api, container, { rateLimitEnabled: deps.config.NODE_ENV !== 'test' });
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler(deps.logger));
  return app;
}
