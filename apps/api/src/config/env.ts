import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3333),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url(),
  // PEM da CA do Supabase (prod-ca-2021.crt). Com ela, a conexão com o banco valida certificado e host.
  DATABASE_CA_CERT: z.string().includes('-----BEGIN CERTIFICATE-----').optional(),
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  WEB_ORIGIN: z.url(),
  // Regex (ancorada pelo app) das URLs de preview da web, ex.: deploys de PR na Vercel.
  WEB_PREVIEW_ORIGIN_PATTERN: z
    .string()
    .refine(isValidRegex, 'Regex inválida')
    .optional(),
  CRON_SECRET: z.string().min(32),
  // Web Push (sub-projeto 5, Parte B, W1): as três juntas, ou nenhuma (push desligado).
  // base64url: a pública tem 65 bytes (87 caracteres) e a privada 32 (43). Chave trocada falharia todo envio em silêncio.
  VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{87}$/, 'Chave pública VAPID inválida').optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Chave privada VAPID inválida').optional(),
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)/, 'Use mailto: ou https://').optional(),
  // Assistente com IA (spec 2026-11-18): sem a chave, o assistente fica desligado (A3).
  ANTHROPIC_API_KEY: z.string().startsWith('sk-ant-', 'Chave da Anthropic inválida').optional(),
  AI_MODEL: z.string().min(1).default('claude-haiku-4-5-20251001'),
  // A4: e-mails separados por vírgula que podem usar o assistente; `*` libera toda conta real; vazio = ninguém.
  AI_ALLOWED_EMAILS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean) : [])),
  // Sub-projeto 24 (P11): desligada, todos são tratados como Pro e nada é bloqueado (como antes). Em produção só liga
  // no lançamento (sub-projeto D), porque sem o pagamento ninguém sairia do bloqueio.
  BILLING_ENFORCED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // P8: contas com o Pro de cortesia, sem vencimento (mesmo formato de AI_ALLOWED_EMAILS, sem `*`).
  COURTESY_EMAILS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean) : [])),
  // Sub-projeto 25: Mercado Pago. Sem o token, as rotas de pagamento respondem 503. Credenciais de TESTE no
  // desenvolvimento e nas prévias; as de produção só no lançamento (M10).
  MP_ACCESS_TOKEN: z.string().regex(/^(APP_USR|TEST)-[\w-]+$/, 'Access token do Mercado Pago inválido').optional(),
  // Assinatura secreta dos avisos (Suas integrações → Webhooks); confere o x-signature.
  MP_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Só no sandbox: o e-mail do comprador de teste (o Mercado Pago não aceita pagador real com vendedor de teste).
  MP_TEST_PAYER_EMAIL: z.email().optional(),
}).refine(
  (e) => [e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].every((v) => v === undefined) || [e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].every((v) => v !== undefined),
  { message: 'Informe VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT juntas', path: ['VAPID_PUBLIC_KEY'] },
).refine((e) => (e.MP_ACCESS_TOKEN === undefined) === (e.MP_WEBHOOK_SECRET === undefined), {
  message: 'Informe MP_ACCESS_TOKEN e MP_WEBHOOK_SECRET juntas',
  path: ['MP_ACCESS_TOKEN'],
});

function isValidRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))].join(', ');
    throw new Error(`Variáveis de ambiente inválidas ou ausentes: ${fields}`);
  }
  return parsed.data;
}
