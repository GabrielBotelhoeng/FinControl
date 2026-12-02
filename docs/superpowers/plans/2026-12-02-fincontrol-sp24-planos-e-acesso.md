# Planos e acesso (sub-projeto 24) — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** cada conta passa a ter uma assinatura (`trial`, `active`, `expired`, `courtesy`) que decide o que ela usa (Essencial, Pro ou bloqueio), com a exclusão depois de 30 dias sem plano, tudo atrás da chave `BILLING_ENFORCED`, desligada em produção.

**Architecture:** a API é a fonte da verdade. Uma tabela `subscriptions` (1:1 com o perfil) e uma `trial_history` (hash do e-mail), uma função pura `effectivePlan`, um middleware `requireActive` (402 `subscription_expired`) logo depois do provisionamento e um `requirePro` (402 `plan_required`) nas rotas do Pro. A web lê `GET /me/subscription` com `useSubscription()` e desenha cadeado, prévia, faixa do teste e tela de bloqueio. Uma rota de cron diária expira e apaga; um script de lançamento prepara os testes de P12 para o sub-projeto D. O site passa a mostrar Essencial e Pro.

**Tech Stack:** Express 5, Prisma 7 (Postgres 17), Zod 4, Vitest + Supertest (API contra Postgres real), React 19 + TanStack Query 5 + Testing Library, Playwright, `pg` no E2E.

**Spec:** `docs/superpowers/specs/2026-12-02-fincontrol-sp24-planos-e-acesso-design.md` (P1–P12 e critérios de aceite 1–9).

## Global Constraints

- Preços (P1): Essencial **R$ 10,99/mês** e **R$ 109,90/ano**; Pro **R$ 19,99/mês** e **R$ 199,90/ano**. Sem plano grátis. Dinheiro sempre em centavos inteiros (`1099`, `10990`, `1999`, `19990`).
- Teste: **7 dias do Pro** (P3). Carência: **30 dias** depois do bloqueio, depois a conta é **apagada** com a mesma exclusão de conta que já existe (P4, `profile.service.deleteAccount`).
- Pro (P2): assistente, exportação de relatórios em **PDF e Excel**, patrimônio, dívidas com plano de quitação, empréstimos com a comparação do Banco Central. Relatórios **na tela** e o CSV continuam no Essencial.
- Rotas do Pro na API: `/assistant`, `/assets`, `/net-worth`, `/debts`, `/loans`, `/banks`, `/reports/export.pdf`, `/reports/export.xlsx` → **402** `{ code: 'plan_required', plan: 'pro' }`.
- Conta bloqueada: **402** `{ code: 'subscription_expired', deleteAt }` em tudo, exceto `GET /me`, `DELETE /me`, `GET /me/subscription` e `GET /me/export`.
- `BILLING_ENFORCED` (P11): **desligada** = todo mundo é Pro, nada é bloqueado e **nenhuma consulta nova por requisição**. Fica desligada em produção. Nos testes da API o padrão é desligada (critério 3); os testes novos ligam pelo `config`. No E2E fica **ligada**.
- `COURTESY_EMAILS` (P8): mesmo formato de `AI_ALLOWED_EMAILS` (vírgulas, sem diferenciar maiúsculas), sem `*`.
- A demo (conta anônima) **nunca** tem linha em `subscriptions` e é sempre Pro (P10).
- P9: `trial_history.email_hash` = SHA-256 hex de `lower(trim(email))`, igual em Node e no SQL da migration.
- P5: avisos só dentro do app; o e-mail fica numa porta `Notifier` que hoje não envia nada.
- Migration: testada contra a **estrutura** de produção (sem dados) num Postgres descartável; **nunca aplicada em produção** neste sub-projeto (pede aprovação do usuário). O comando de lançamento existe e é testado, mas **só roda no sub-projeto D**.
- Paridade celular/computador: tudo validado a **360, 390 e 1440 px**.
- Commits convencionais em português citando o sub-projeto 24. Sem push (o DevOps faz PR e merge).
- Vercel Hobby aceita até 100 crons por projeto, cada um no máximo uma vez por dia (docs da Vercel, consultadas em 2026-12-02): a rotina diária ganha uma rota própria.

## Review Focus

1. **Assinatura que vence entre duas passadas do cron.** O teste acabou às 10:00 e o cron só roda no dia seguinte. Esperado: bloqueado às 10:00 em ponto (o plano é calculado na hora). Teste na Task 2 (7 dias exatos → `blocked`) e na Task 5 (`trial` com `trial_ends_at` no passado e `status` ainda `trial` recebe 402).
2. **Recriar a conta com o mesmo e-mail em outra caixa (`Ana@X.com ` vs `ana@x.com`).** Esperado: não ganha outro teste. Teste na Task 3 (mesmo e-mail com maiúsculas e espaço).
3. **Conta bloqueada tentando sair do bloqueio por uma rota "aberta" com barra no fim ou outro método** (`GET /me/`, `PATCH /me`, `POST /me/export`). Esperado: só os quatro pares método+rota da lista passam; `/me/` com barra final vale como `/me`. Teste na Task 5.
4. **Conta de cortesia ou ativa sendo apagada pela rotina**, e a carência começando antes do lançamento (P9 com a chave desligada grava `expired_at` meses antes). Esperado: a rotina não toca em `trial`/`active` válidos, `courtesy` nem demo; o lançamento reinicia a carência de quem já estava `expired`. Testes na Task 6 e na Task 7.
5. **402 no meio do uso** (a assinatura venceu com a aba aberta). Esperado: a web troca para a tela de bloqueio sem recarregar. Teste na Task 8 (`onPaymentRequired` é chamado no 402) e na Task 10 (o `AppShell` troca para a tela de bloqueio quando a assinatura é buscada de novo).

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `apps/api/src/config/env.ts` (modificar) | `BILLING_ENFORCED` e `COURTESY_EMAILS`. |
| `apps/api/prisma/schema.prisma` (modificar) | `Subscription`, `TrialHistory` e os enums. |
| `apps/api/prisma/migrations/20261202120000_planos_e_acesso/migration.sql` (criar) | Tabelas, checagens, RLS e o preenchimento de P12 e P9. |
| `packages/shared/src/schemas/subscription.ts` (criar) | Tipos `SubscriptionStatus`, `PaidPlan`, `EffectivePlan`, `SubscriptionDTO`, códigos de problema. |
| `apps/api/src/domain/plans.ts` (criar) | `effectivePlan`, `accessEndsAt`, `deleteAtOf`, `daysLeft`, `trialEndFrom` (funções puras). |
| `apps/api/src/modules/subscriptions/subscriptions.repository.ts` (criar) | Leitura e escrita de `subscriptions`/`trial_history`, `emailHash`, `createInitialSubscription`. |
| `apps/api/src/modules/subscriptions/subscriptions.service.ts` (criar) | `access`, `summary`, `runDaily`. |
| `apps/api/src/modules/subscriptions/subscriptions.routes.ts` (criar) | `GET /me/subscription`. |
| `apps/api/src/modules/subscriptions/launch.ts` (criar) | `prepareLaunch` (P12, critério 9). |
| `apps/api/scripts/launch-billing.ts` (criar) | O comando que o sub-projeto D roda (dry-run por padrão). |
| `apps/api/src/infra/notifier.ts` (criar) | Porta `Notifier` dos avisos por e-mail (P5), silenciosa por enquanto. |
| `apps/api/src/modules/profile/data-export.ts` (criar) | `GET /me/export` (LGPD: "Baixar meus dados"). |
| `apps/api/src/http/access.ts` (criar) | `requireActive`, `requirePro`, `planOf`. |
| `apps/api/src/http/errors.ts`, `problem.ts` (modificar) | `PaymentRequiredError` e extensões no problem+json. |
| `apps/api/src/http/app.ts`, `routes.ts`, `container.ts`, `deps.ts` (modificar) | Ligação do gate, das rotas, do cron e do `Notifier`. |
| `apps/api/src/modules/profile/provisioning.ts`, `profile.routes.ts` (modificar) | Assinatura inicial na criação do perfil; rota de exportação. |
| `apps/api/src/modules/dashboard/*` (modificar) | Painel sem patrimônio fora do Pro. |
| `apps/api/src/modules/reports/reports.routes.ts` (modificar) | PDF e Excel só no Pro. |
| `apps/api/src/modules/demo/cron.routes.ts`, `apps/api/vercel.json` (modificar) | Rota e agenda da rotina diária. |
| `apps/web/src/lib/api-client.ts`, `apps/web/src/app/providers.tsx` (modificar) | `ApiError.code` e `onPaymentRequired`. |
| `apps/web/src/features/subscription/*` (criar) | `useSubscription`, `ProOnly`, `UpgradePreview`, `TrialBanner`, `BlockedScreen`, `PlansPage`. |
| `apps/web/src/app/nav.tsx`, `app-shell.tsx`, `routes.tsx` (modificar) | Cadeado no menu, faixa, tela de bloqueio, rota `/planos`. |
| `apps/web/src/features/reports/reports-page.tsx` (modificar) | Cadeado no PDF e no Excel. |
| `apps/web/src/features/site/*`, `apps/web/index.html` (modificar) | Dois planos, sem "Grátis", JSON-LD. |
| `e2e/tests/planos.spec.ts`, `e2e/tests/subscription-db.ts` (criar), `e2e/playwright.config.ts`, `e2e/package.json` (modificar) | E2E com a chave ligada. |
| `docs/HANDOFF.md` (modificar) | Registro do sub-projeto 24 e os passos de produção. |

Comandos (na raiz do floor `C:/Users/botel/OneDrive/Desktop/.maestri/floors/fincontrol--featplanos-e-acesso`): `npm run db:up`, `npm test -w @fincontrol/api`, `npm test -w @fincontrol/web`, `npm test -w @fincontrol/shared`, `npm run lint`, `npm run typecheck`, `npm run test:e2e`. Um teste só: `npx vitest run test/arquivo.test.ts -t "nome"` dentro de `apps/api` (ou `apps/web`).

---

### Task 1: Configuração, schema e migration (com P12 e P9)

**Files:**
- Modify: `apps/api/src/config/env.ts`, `apps/api/src/config/env.test.ts`, `apps/api/.env.example`, `apps/api/prisma/schema.prisma`, `apps/api/test/helpers/db.ts`
- Create: `apps/api/prisma/migrations/20261202120000_planos_e_acesso/migration.sql`

**Interfaces:**
- Produces: `config.BILLING_ENFORCED: boolean`, `config.COURTESY_EMAILS: string[]`; modelos Prisma `db.subscription` (`userId`, `status`, `plan`, `billingCycle`, `trialEndsAt`, `currentPeriodEnd`, `expiredAt`, `provider`, `providerRef`, `createdAt`, `updatedAt`) e `db.trialHistory` (`emailHash`, `usedAt`); enums `SubscriptionStatus`, `PaidPlan`, `BillingCycle`.

- [x] **Step 1: Teste das variáveis novas**

Em `apps/api/src/config/env.test.ts`, dentro do `describe('loadConfig')`:

```ts
  it('planos (sub-projeto 24): chave desligada por padrão e lista de cortesia normalizada', () => {
    expect(loadConfig({ ...process.env, BILLING_ENFORCED: undefined }).BILLING_ENFORCED).toBe(false);
    expect(loadConfig({ ...process.env, BILLING_ENFORCED: 'true' }).BILLING_ENFORCED).toBe(true);
    expect(() => loadConfig({ ...process.env, BILLING_ENFORCED: 'sim' })).toThrow(/BILLING_ENFORCED/);
    expect(loadConfig({ ...process.env, COURTESY_EMAILS: ' Eu@X.com, ,ju@y.com ' }).COURTESY_EMAILS).toEqual(['eu@x.com', 'ju@y.com']);
    expect(loadConfig({ ...process.env, COURTESY_EMAILS: undefined }).COURTESY_EMAILS).toEqual([]);
  });
```

- [x] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run src/config/env.test.ts -t "planos"` — Expected: FAIL (`BILLING_ENFORCED` é `undefined`).

- [x] **Step 3: Implementar no `envSchema`**

Logo depois de `AI_ALLOWED_EMAILS` em `apps/api/src/config/env.ts`:

```ts
  // Sub-projeto 24 (P11): desligada, todos são tratados como Pro e nada é bloqueado (como antes). Em produção só liga
  // no lançamento (sub-projeto D), porque sem o pagamento ninguém sairia do bloqueio.
  BILLING_ENFORCED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // P8: contas com o Pro de cortesia, sem vencimento (mesmo formato de AI_ALLOWED_EMAILS, sem `*`).
  COURTESY_EMAILS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean) : [])),
```

Em `apps/api/.env.example`, no fim:

```
# Sub-projeto 24: planos. Em desenvolvimento, ligada para ver o cadeado, a faixa do teste e o bloqueio.
# Em produção fica false até o lançamento (sub-projeto D).
BILLING_ENFORCED=true
# Pro de cortesia (P8): e-mails separados por vírgula.
COURTESY_EMAILS=
```

Run: `npx vitest run src/config/env.test.ts` — Expected: PASS.

- [x] **Step 4: Schema do Prisma**

Em `apps/api/prisma/schema.prisma`, depois do `enum AssetKind`:

```prisma
/// Sub-projeto 24: estado da assinatura. O plano efetivo sai de `effectivePlan` (src/domain/plans.ts).
enum SubscriptionStatus {
  trial
  active
  expired
  courtesy
}

enum PaidPlan {
  essential
  pro
}

enum BillingCycle {
  monthly
  yearly
}
```

No `model Profile`, depois de `assets            Asset[]`:

```prisma
  subscription      Subscription?
```

No fim do arquivo:

```prisma
/// Assinatura da conta (sub-projeto 24), 1:1 com o perfil. A demo não tem linha (P10: sempre Pro).
/// `trial_ends_at` nulo num `trial` = "começa no lançamento" (P12), tratado como Pro.
model Subscription {
  userId           String             @id @map("user_id") @db.Uuid
  status           SubscriptionStatus
  plan             PaidPlan?
  billingCycle     BillingCycle?      @map("billing_cycle")
  trialEndsAt      DateTime?          @map("trial_ends_at") @db.Timestamptz
  currentPeriodEnd DateTime?          @map("current_period_end") @db.Timestamptz
  expiredAt        DateTime?          @map("expired_at") @db.Timestamptz
  provider         String?
  providerRef      String?            @map("provider_ref")
  createdAt        DateTime           @default(now()) @map("created_at") @db.Timestamptz
  updatedAt        DateTime           @updatedAt @map("updated_at") @db.Timestamptz
  user             Profile            @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([status, expiredAt])
  @@map("subscriptions")
}

/// P9: quem já usou o teste, pelo SHA-256 do e-mail (minúsculo, sem espaços). Sobrevive à exclusão da conta e não
/// guarda o e-mail.
model TrialHistory {
  emailHash String   @id @map("email_hash")
  usedAt    DateTime @default(now()) @map("used_at") @db.Timestamptz

  @@map("trial_history")
}
```

- [x] **Step 5: Migration**

Gerar a base e trocar o conteúdo pelo SQL abaixo (o nome da pasta fica `20261202120000_planos_e_acesso`; renomeie a pasta gerada se o carimbo for outro):

Run (em `apps/api`, banco local de pé): `npx prisma migrate dev --create-only --name planos_e_acesso`

`apps/api/prisma/migrations/20261202120000_planos_e_acesso/migration.sql`:

```sql
-- Sub-projeto 24: planos e acesso.

CREATE TYPE "SubscriptionStatus" AS ENUM ('trial', 'active', 'expired', 'courtesy');
CREATE TYPE "PaidPlan" AS ENUM ('essential', 'pro');
CREATE TYPE "BillingCycle" AS ENUM ('monthly', 'yearly');

CREATE TABLE "subscriptions" (
    "user_id" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "plan" "PaidPlan",
    "billing_cycle" "BillingCycle",
    "trial_ends_at" TIMESTAMPTZ,
    "current_period_end" TIMESTAMPTZ,
    "expired_at" TIMESTAMPTZ,
    "provider" TEXT,
    "provider_ref" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("user_id"),
    -- Plano pago sempre diz qual é; bloqueio sempre diz desde quando (a carência de 30 dias conta daí).
    CONSTRAINT "subscriptions_active_plan_check" CHECK ("status" <> 'active' OR "plan" IS NOT NULL),
    CONSTRAINT "subscriptions_expired_at_check" CHECK ("status" <> 'expired' OR "expired_at" IS NOT NULL)
);

CREATE INDEX "subscriptions_status_expired_at_idx" ON "subscriptions"("status", "expired_at");

ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- P9: hash do e-mail de quem já usou o teste.
CREATE TABLE "trial_history" (
    "email_hash" TEXT NOT NULL,
    "used_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trial_history_pkey" PRIMARY KEY ("email_hash")
);

-- A API (dona das tabelas) ignora RLS; anon/authenticated ficam sem policy (padrão de 20261111062026_rls_e_constraints).
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "trial_history" ENABLE ROW LEVEL SECURITY;

-- P12: toda conta real que já existe ganha o teste "a partir do lançamento" (data nula = Pro até o sub-projeto D
-- preencher). A cortesia (P8) não entra aqui: a lista vive numa variável de ambiente; a API marca no primeiro acesso
-- e o comando de lançamento marca quem ainda não entrou.
INSERT INTO "subscriptions" ("user_id", "status", "trial_ends_at", "updated_at")
SELECT p."id", 'trial', NULL, CURRENT_TIMESTAMP
FROM "profiles" p
WHERE p."is_demo" = false
ON CONFLICT ("user_id") DO NOTHING;

-- P9 para as contas que já existem: quem já tem conta já está "no teste". Só no Supabase (o banco local e o de testes
-- não têm o schema auth). Mesmo hash do Node: sha256(lower(trim(email))) em hex.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO "trial_history" ("email_hash", "used_at")
    SELECT encode(sha256(convert_to(lower(btrim(u."email")), 'UTF8')), 'hex'), CURRENT_TIMESTAMP
    FROM auth.users u
    JOIN "profiles" p ON p."id" = u."id"
    WHERE p."is_demo" = false AND u."email" IS NOT NULL AND btrim(u."email") <> ''
    ON CONFLICT ("email_hash") DO NOTHING;
  END IF;
END $$;
```

Em `apps/api/test/helpers/db.ts`, acrescente `"trial_history"` à lista do `TRUNCATE` (a `subscriptions` cai junto pelo `CASCADE` de `profiles`):

```ts
    'TRUNCATE "transactions", "loans", "bank_rates", "budgets", "goal_contributions", "goals", "recurrence_skips", "recurrences", "categories", "accounts", "profiles", "deleted_users", "trial_history" CASCADE',
```

- [x] **Step 6: Aplicar no banco local e rodar a suíte inteira com a chave desligada**

Run (em `apps/api`): `npx prisma migrate dev` (aplica no `fincontrol_dev` e gera o client) e depois `npm test -w @fincontrol/api` na raiz.
Expected: tudo passa, sem mudar nenhum teste existente (critério 3; o teste do `env` novo também).

- [x] **Step 7: Testar a migration contra a estrutura de produção (critério 8)**

Num Postgres 17 descartável (porta 55432; nunca o 5435), com a **estrutura** de produção e dados fictícios. O dump é só de esquema (`--schema-only`): nenhum dado de produção sai do Supabase. A URL vem do arquivo de segredos sem aparecer na tela.

```bash
docker run -d --rm --name sp24-mig -e POSTGRES_PASSWORD=sp24 -p 55432:5432 postgres:17
PROD_URL="$(node --env-file=.secrets/api.production.env -e 'process.stdout.write(process.env.DIRECT_URL ?? process.env.DATABASE_URL)')"
docker run --rm --network host -e PROD_URL="$PROD_URL" postgres:17 \
  sh -c 'pg_dump "$PROD_URL" --schema-only --schema=public --no-owner --no-privileges' > "$TMP/estrutura-public.sql"
docker run --rm --network host -e PROD_URL="$PROD_URL" postgres:17 \
  sh -c 'pg_dump "$PROD_URL" --schema-only --table=auth.users --no-owner --no-privileges' > "$TMP/estrutura-auth-users.sql"
unset PROD_URL
L=postgresql://postgres:sp24@localhost:55432/postgres
psql "$L" -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA auth; CREATE ROLE anon; CREATE ROLE authenticated;'
psql "$L" -v ON_ERROR_STOP=1 -f "$TMP/estrutura-auth-users.sql"
psql "$L" -v ON_ERROR_STOP=1 -f "$TMP/estrutura-public.sql"
```

(`$TMP` = o scratchpad da sessão. Se o `pg_dump` contra produção for bloqueado pelo classificador, peça ao Orquestrador que o usuário rode as duas linhas do `pg_dump` com `! ` e siga daqui.) Se o `estrutura-auth-users.sql` reclamar de tipo ou função do Supabase que não existe, remova só a linha com erro do arquivo (a tabela precisa apenas de `id` e `email`) e anote no relatório.

Dados fictícios e a migration:

```bash
psql "$L" -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-000000000001', ' Ana@Exemplo.com '),
  ('00000000-0000-0000-0000-000000000002', 'bia@exemplo.com');
INSERT INTO profiles (id, name, is_demo, updated_at) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Ana', false, now()),
  ('00000000-0000-0000-0000-000000000002', 'Bia', false, now()),
  ('00000000-0000-0000-0000-000000000003', 'Visitante', true, now());
SQL
psql "$L" -v ON_ERROR_STOP=1 -f apps/api/prisma/migrations/20261202120000_planos_e_acesso/migration.sql
psql "$L" -t -A -c "SELECT user_id, status, trial_ends_at IS NULL FROM subscriptions ORDER BY user_id"
psql "$L" -t -A -c "SELECT email_hash FROM trial_history ORDER BY 1"
node -e "const c=require('node:crypto');for(const e of [' Ana@Exemplo.com ','bia@exemplo.com'])console.log(c.createHash('sha256').update(e.trim().toLowerCase(),'utf8').digest('hex'))" | sort
docker stop sp24-mig
```

Expected: duas linhas `...|trial|t` (Ana e Bia; a demo fica de fora), e os dois hashes do `trial_history` iguais aos dois do Node. Se a tabela `profiles` de produção tiver outra coluna obrigatória sem padrão, inclua-a no `INSERT` fictício (é a estrutura real mandando, não um erro da migration).

- [x] **Step 8: Commit**

```bash
git add apps/api/src/config apps/api/.env.example apps/api/prisma apps/api/test/helpers/db.ts
git commit -m "feat(api): tabelas de assinatura e histórico de teste, com o preenchimento das contas existentes (sub-projeto 24)"
```

---

### Task 2: `effectivePlan` e os tipos compartilhados (critério 1)

**Files:**
- Create: `packages/shared/src/schemas/subscription.ts`, `apps/api/src/domain/plans.ts`, `apps/api/src/domain/plans.test.ts`
- Modify: `packages/shared/src/schemas/index.ts`

**Interfaces:**
- Produces (shared): `SubscriptionStatus`, `PaidPlan`, `EffectivePlan`, `BillingCycle`, `ProDataCountsDTO`, `SubscriptionDTO`, `PLAN_REQUIRED = 'plan_required'`, `SUBSCRIPTION_EXPIRED = 'subscription_expired'`.
- Produces (API): `type SubscriptionState`, `TRIAL_DAYS = 7`, `GRACE_DAYS = 30`, `DAY_MS`, `accessEndsAt(sub): Date | null`, `effectivePlan(sub: SubscriptionState | null, now: Date, enforced: boolean): EffectivePlan`, `deleteAtOf(sub, now, enforced): Date | null`, `daysLeft(until: Date, now: Date): number`, `trialEndFrom(now: Date): Date`.

- [x] **Step 1: Tipos compartilhados**

`packages/shared/src/schemas/subscription.ts`:

```ts
/** Sub-projeto 24: assinatura e plano efetivo. */
export type SubscriptionStatus = 'trial' | 'active' | 'expired' | 'courtesy';
export type PaidPlan = 'essential' | 'pro';
/** O que a conta usa agora: o plano, ou `blocked` (sem plano, P4). */
export type EffectivePlan = PaidPlan | 'blocked';
export type BillingCycle = 'monthly' | 'yearly';

/** Prévia do upgrade (P7): só contagens, nunca o conteúdo. */
export type ProDataCountsDTO = { assets: number; debts: number; loans: number; transactions: number };

export type SubscriptionDTO = {
  status: SubscriptionStatus;
  plan: EffectivePlan;
  billingCycle: BillingCycle | null;
  /** Fim do teste (ISO). Nulo fora do `trial` ou no teste que ainda começa no lançamento (P12). */
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  /** Quando a conta bloqueada será apagada (ISO), bloqueio + 30 dias. Nulo se não está bloqueada. */
  deleteAt: string | null;
  daysUntilDelete: number | null;
  /** `BILLING_ENFORCED` (P11). Desligada, nada é bloqueado e a web não mostra faixa nem cadeado. */
  enforced: boolean;
  /** Só no Essencial: o que está guardado atrás do cadeado (P6, P7). */
  proData: ProDataCountsDTO | null;
};

/** `code` dos 402 da API. */
export const PLAN_REQUIRED = 'plan_required';
export const SUBSCRIPTION_EXPIRED = 'subscription_expired';
```

Em `packages/shared/src/schemas/index.ts`, acrescente `export * from './subscription';` junto dos outros `export *`.

- [x] **Step 2: Testes da função pura**

`apps/api/src/domain/plans.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { DAY_MS, daysLeft, deleteAtOf, effectivePlan, trialEndFrom, type SubscriptionState } from './plans';

const NOW = new Date('2026-12-02T15:00:00Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const sub = (over: Partial<SubscriptionState>): SubscriptionState => ({
  status: 'trial', plan: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null, ...over,
});

describe('effectivePlan (sub-projeto 24, critério 1)', () => {
  it('chave desligada: tudo é Pro, até expirado (P11)', () => {
    expect(effectivePlan(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, false)).toBe('pro');
    expect(effectivePlan(sub({ status: 'active', plan: 'essential', currentPeriodEnd: at(DAY_MS) }), NOW, false)).toBe('pro');
  });

  it('sem linha (a demo, P10) é Pro', () => {
    expect(effectivePlan(null, NOW, true)).toBe('pro');
  });

  it('teste: Pro com 6 dias e 23 h; bloqueado aos 7 dias exatos e depois', () => {
    const started = at(-(6 * DAY_MS + 23 * HOUR));
    const trial = sub({ trialEndsAt: new Date(started.getTime() + 7 * DAY_MS) });
    expect(effectivePlan(trial, NOW, true)).toBe('pro');
    expect(effectivePlan(sub({ trialEndsAt: NOW }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ trialEndsAt: at(-1) }), NOW, true)).toBe('blocked');
  });

  it('teste que começa no lançamento (data nula, P12) é Pro', () => {
    expect(effectivePlan(sub({ trialEndsAt: null }), NOW, true)).toBe('pro');
  });

  it('ativo: o plano pago até o fim do período; depois, bloqueado', () => {
    expect(effectivePlan(sub({ status: 'active', plan: 'essential', currentPeriodEnd: at(HOUR) }), NOW, true)).toBe('essential');
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: at(HOUR) }), NOW, true)).toBe('pro');
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: NOW }), NOW, true)).toBe('blocked');
  });

  it('expirado é bloqueado; cortesia é Pro sem vencimento', () => {
    expect(effectivePlan(sub({ status: 'expired', expiredAt: at(-HOUR) }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ status: 'courtesy' }), NOW, true)).toBe('pro');
  });
});

describe('deleteAtOf e daysLeft', () => {
  it('bloqueado: 30 dias depois do fim do acesso, mesmo antes de a rotina gravar o `expired`', () => {
    expect(deleteAtOf(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, true)).toEqual(at(29 * DAY_MS));
    expect(deleteAtOf(sub({ trialEndsAt: at(-2 * DAY_MS) }), NOW, true)).toEqual(at(28 * DAY_MS));
  });

  it('nulo quando não está bloqueado ou com a chave desligada', () => {
    expect(deleteAtOf(sub({ trialEndsAt: at(DAY_MS) }), NOW, true)).toBeNull();
    expect(deleteAtOf(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, false)).toBeNull();
  });

  it('dias restantes arredondados para cima, nunca negativos', () => {
    expect(daysLeft(at(6 * DAY_MS + 23 * HOUR), NOW)).toBe(7);
    expect(daysLeft(at(HOUR), NOW)).toBe(1);
    expect(daysLeft(at(-HOUR), NOW)).toBe(0);
    expect(trialEndFrom(NOW)).toEqual(at(7 * DAY_MS));
  });
});
```

- [x] **Step 3: Ver falhar**

Run (em `apps/api`): `npx vitest run src/domain/plans.test.ts` — Expected: FAIL (módulo `./plans` não existe).

- [x] **Step 4: Implementar**

`apps/api/src/domain/plans.ts`:

```ts
import type { BillingCycle, EffectivePlan, PaidPlan, SubscriptionStatus } from '@fincontrol/shared';

/** Sub-projeto 24 (P3 e P4). */
export const TRIAL_DAYS = 7;
export const GRACE_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionState = {
  status: SubscriptionStatus;
  plan: PaidPlan | null;
  billingCycle?: BillingCycle | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  expiredAt: Date | null;
};

/** Até quando a conta tem acesso (ou desde quando não tem, no `expired`). Nulo = sem fim. */
export function accessEndsAt(sub: SubscriptionState): Date | null {
  switch (sub.status) {
    case 'trial':
      return sub.trialEndsAt;
    case 'active':
      return sub.currentPeriodEnd;
    case 'expired':
      return sub.expiredAt;
    case 'courtesy':
      return null;
  }
}

/**
 * O plano que vale agora. O fim do teste e do período é conferido na hora, sem esperar a rotina diária gravar o
 * `expired`. `sub` nulo é a demo (P10). Com a chave desligada (P11), todo mundo é Pro.
 */
export function effectivePlan(sub: SubscriptionState | null, now: Date, enforced: boolean): EffectivePlan {
  if (!enforced || sub === null || sub.status === 'courtesy') return 'pro';
  if (sub.status === 'expired') return 'blocked';
  const end = accessEndsAt(sub);
  if (end !== null && now.getTime() >= end.getTime()) return 'blocked';
  return sub.status === 'trial' ? 'pro' : (sub.plan ?? 'essential');
}

/** Quando a conta bloqueada será apagada (P4): fim do acesso + 30 dias. Nulo se ela não está bloqueada. */
export function deleteAtOf(sub: SubscriptionState | null, now: Date, enforced: boolean): Date | null {
  if (sub === null || effectivePlan(sub, now, enforced) !== 'blocked') return null;
  const end = accessEndsAt(sub) ?? now;
  return new Date(end.getTime() + GRACE_DAYS * DAY_MS);
}

/** Dias que faltam, arredondados para cima ("faltam 7 dias" no primeiro dia do teste). */
export const daysLeft = (until: Date, now: Date): number => Math.max(0, Math.ceil((until.getTime() - now.getTime()) / DAY_MS));

export const trialEndFrom = (now: Date): Date => new Date(now.getTime() + TRIAL_DAYS * DAY_MS);
```

- [x] **Step 5: Ver passar**

Run: `npx vitest run src/domain/plans.test.ts` e `npm run typecheck` (raiz) — Expected: PASS e sem erros.

- [x] **Step 6: Commit**

```bash
git add packages/shared/src/schemas apps/api/src/domain/plans.ts apps/api/src/domain/plans.test.ts
git commit -m "feat(api): plano efetivo calculado na hora, com teste, carência e chave geral (sub-projeto 24)"
```

---

### Task 3: Assinatura inicial na criação da conta, cortesia e "um teste por pessoa" (P3, P8, P9; critério 5)

**Files:**
- Create: `apps/api/src/modules/subscriptions/subscriptions.repository.ts`, `apps/api/test/subscriptions.test.ts`
- Modify: `apps/api/src/modules/profile/provisioning.ts`, `apps/api/src/http/container.ts`

**Interfaces:**
- Consumes: `trialEndFrom`, `SubscriptionState` (Task 2); `db.subscription`, `db.trialHistory` (Task 1).
- Produces: `emailHash(email: string): string`; `createInitialSubscription(tx: DbClient, claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>, opts: { now: Date; courtesyEmails: readonly string[] }): Promise<void>`; `createSubscriptionsRepository(db: Db)` com `find(userId): Promise<SubscriptionState | null>`, `ensureLegacy(userId, email: string | null, now: Date): Promise<void>`, `setCourtesy(userId)`, `leaveCourtesy(userId, trialEndsAt: Date)`, `proDataCounts(userId): Promise<ProDataCountsDTO>` (os dois da rotina entram na Task 6); `type SubscriptionsRepository`; `createProvisioner(db, opts: { clock: () => Date; courtesyEmails: readonly string[] })`.

- [x] **Step 1: Testes**

`apps/api/test/subscriptions.test.ts`:

```ts
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { emailHash } from '../src/modules/subscriptions/subscriptions.repository';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser, tokenFor } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const config = { ...loadConfig(), BILLING_ENFORCED: true, COURTESY_EMAILS: ['cortesia@fincontrol.dev'] };
const { app } = buildTestApp({ config });
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

describe('assinatura na criação da conta (sub-projeto 24)', () => {
  beforeEach(resetDb);

  it('conta nova começa com 7 dias de teste do Pro e entra no histórico de teste (P3, P9)', async () => {
    const user = await newUser({ email: 'nova@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('nova@fincontrol.dev') } })).toBe(1);
  });

  it('recriar a conta com o mesmo e-mail (em outra caixa) não dá outro teste (P9, critério 5)', async () => {
    const first = await newUser({ email: 'repete@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(first.auth).expect(200);
    await request(app).delete('/api/v1/me').set(first.auth).expect(204);

    const again = await newUser({ email: ' Repete@FinControl.dev ' });
    await request(app).get('/api/v1/me').set(again.auth).expect(200);
    expect(await row(again.id)).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });

  it('e-mail da lista de cortesia nasce como cortesia (P8)', async () => {
    const user = await newUser({ email: 'Cortesia@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy', trialEndsAt: null });
  });

  it('a demo não ganha linha (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    await request(app).get('/api/v1/me').set(visitor.auth).expect(200);
    expect(await row(visitor.id)).toBeNull();
  });

  it('duas requisições ao mesmo tempo no primeiro acesso criam uma linha só', async () => {
    const id = crypto.randomUUID();
    const auth = { Authorization: `Bearer ${await tokenFor({ id, email: 'dupla@fincontrol.dev' })}` };
    await Promise.all([request(app).get('/api/v1/me').set(auth), request(app).get('/api/v1/accounts').set(auth)]);
    expect(await testDb.subscription.count({ where: { userId: id } })).toBe(1);
    expect(await row(id)).toMatchObject({ status: 'trial' });
  });
});
```

- [x] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/subscriptions.test.ts` — Expected: FAIL (módulo `subscriptions.repository` não existe).

- [x] **Step 3: Repositório**

`apps/api/src/modules/subscriptions/subscriptions.repository.ts`:

```ts
import { createHash } from 'node:crypto';
import type { ProDataCountsDTO } from '@fincontrol/shared';
import { trialEndFrom, type SubscriptionState } from '../../domain/plans';
import type { Prisma } from '../../generated/prisma/client';
import type { Db, DbClient } from '../../infra/prisma';
import type { AuthClaims } from '../../infra/token-verifier';

/** P9: o mesmo hash do SQL da migration (sha256 de lower(trim(email)), em hex). */
export const emailHash = (email: string): string => createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');

const normalize = (email: string | null): string | null => email?.trim().toLowerCase() || null;

const SELECT = { status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true } as const;

const NO_DATES = { plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null } as const;

/**
 * A linha da conta nova (P3, P8, P9), na mesma transação que cria o perfil. Cortesia pela lista; senão, o teste de
 * 7 dias se o e-mail nunca testou; se já testou, nasce bloqueada. A demo não tem linha (P10).
 */
export async function createInitialSubscription(
  tx: DbClient,
  claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>,
  opts: { now: Date; courtesyEmails: readonly string[] },
): Promise<void> {
  if (claims.isAnonymous) return;
  const email = normalize(claims.email);
  let data: Prisma.SubscriptionCreateManyInput;
  if (email && opts.courtesyEmails.includes(email)) {
    data = { userId: claims.userId, status: 'courtesy' };
  } else {
    // `skipDuplicates` + `count`: duas contas com o mesmo e-mail ao mesmo tempo não ganham dois testes.
    const firstTrial =
      email === null ||
      (await tx.trialHistory.createMany({ data: [{ emailHash: emailHash(email), usedAt: opts.now }], skipDuplicates: true })).count === 1;
    data = firstTrial
      ? { userId: claims.userId, status: 'trial', trialEndsAt: trialEndFrom(opts.now) }
      : { userId: claims.userId, status: 'expired', expiredAt: opts.now };
  }
  await tx.subscription.createMany({ data: [data], skipDuplicates: true });
}

export function createSubscriptionsRepository(db: Db) {
  return {
    find(userId: string): Promise<SubscriptionState | null> {
      return db.subscription.findUnique({ where: { userId }, select: SELECT });
    },
    /**
     * Conta criada antes deste sub-projeto e sem linha (entre a migration e o deploy): mesmo tratamento do
     * preenchimento da migration (P12), teste "a partir do lançamento" e o e-mail no histórico (P9).
     */
    async ensureLegacy(userId: string, email: string | null, now: Date): Promise<void> {
      const normalized = normalize(email);
      await db.$transaction(async (tx) => {
        if (normalized) await tx.trialHistory.createMany({ data: [{ emailHash: emailHash(normalized), usedAt: now }], skipDuplicates: true });
        await tx.subscription.createMany({ data: [{ userId, status: 'trial', trialEndsAt: null }], skipDuplicates: true });
      });
    },
    async setCourtesy(userId: string): Promise<void> {
      await db.subscription.update({ where: { userId }, data: { status: 'courtesy', ...NO_DATES } });
    },
    /** Saiu da lista de cortesia (P8): volta a um teste de 7 dias, sem bloquear na hora (sem apagar nada por engano). */
    async leaveCourtesy(userId: string, trialEndsAt: Date): Promise<void> {
      await db.subscription.updateMany({ where: { userId, status: 'courtesy' }, data: { status: 'trial', ...NO_DATES, trialEndsAt } });
    },
    /** Prévia do upgrade (P7): só contagens. */
    async proDataCounts(userId: string): Promise<ProDataCountsDTO> {
      const [assets, debts, loans, transactions] = await Promise.all([
        db.asset.count({ where: { userId } }),
        db.debt.count({ where: { userId } }),
        db.loan.count({ where: { userId } }),
        db.transaction.count({ where: { userId } }),
      ]);
      return { assets, debts, loans, transactions };
    },
  };
}

export type SubscriptionsRepository = ReturnType<typeof createSubscriptionsRepository>;
```

- [x] **Step 4: Provisionamento**

Em `apps/api/src/modules/profile/provisioning.ts`:

```ts
import { createInitialSubscription } from '../subscriptions/subscriptions.repository';
```

Troque a assinatura (e o comentário) de `createProvisioner`:

```ts
/** Cria o perfil, as categorias padrão e a assinatura (sub-projeto 24) no primeiro acesso. Idempotente e seguro com requisições concorrentes. */
export function createProvisioner(db: Db, opts: { clock: () => Date; courtesyEmails: readonly string[] }): Provisioner {
```

e, dentro da transação, logo depois do `tx.category.createMany(...)`:

```ts
            await createInitialSubscription(tx, claims, { now: opts.clock(), courtesyEmails: opts.courtesyEmails });
```

Em `apps/api/src/http/container.ts`:

```ts
  const provisioner = createProvisioner(deps.db, { clock: deps.clock, courtesyEmails: deps.config.COURTESY_EMAILS });
```

- [x] **Step 5: Ver passar**

Run: `npx vitest run test/subscriptions.test.ts` — Expected: PASS. Depois `npm test -w @fincontrol/api` (raiz) — Expected: tudo passa.

- [x] **Step 6: Commit**

```bash
git add apps/api/src/modules/subscriptions apps/api/src/modules/profile/provisioning.ts apps/api/src/http/container.ts apps/api/test/subscriptions.test.ts
git commit -m "feat(api): conta nova com 7 dias de teste do Pro, cortesia por e-mail e um teste por pessoa (sub-projeto 24)"
```

---

### Task 4: `GET /me/subscription` e `GET /me/export`

**Files:**
- Create: `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/api/src/modules/subscriptions/subscriptions.routes.ts`, `apps/api/src/modules/profile/data-export.ts`, `apps/api/src/infra/notifier.ts`
- Modify: `apps/api/src/http/container.ts`, `apps/api/src/http/deps.ts`, `apps/api/src/http/routes.ts`, `apps/api/src/modules/profile/profile.routes.ts`, `apps/api/test/subscriptions.test.ts`

**Interfaces:**
- Consumes: Tasks 2 e 3.
- Produces: `interface Notifier { subscriptionExpired(input: { userId: string; deleteAt: Date }): Promise<void> }`, `silentNotifier`; `AppDeps.notifier?: Notifier`; `createSubscriptionsService(deps: { repo: SubscriptionsRepository; profile: Pick<ProfileService, 'deleteAccount'>; notifier: Notifier; clock: () => Date; enforced: boolean; courtesyEmails: readonly string[]; logger: Logger })` com `access(claims): Promise<Access>` (`Access = { plan: EffectivePlan; deleteAt: Date | null }`) e `summary(claims): Promise<SubscriptionDTO>`; `type SubscriptionsService`; `container.subscriptions`, `container.dataExport`, `container.clock`; `subscriptionRouter(service)`; `createDataExporter(db).export(userId): Promise<string>`; `profileRouter(service, dataExport, clock)`.

- [ ] **Step 1: Testes**

No fim de `apps/api/test/subscriptions.test.ts`:

```ts
describe('GET /me/subscription', () => {
  beforeEach(resetDb);

  it('teste: Pro, dias restantes, sem prévia nem data de exclusão', async () => {
    const user = await newUser({ email: 'resumo@fincontrol.dev' });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toEqual({
      status: 'trial', plan: 'pro', billingCycle: null, trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS).toISOString(),
      trialDaysLeft: 7, deleteAt: null, daysUntilDelete: null, enforced: true, proData: null,
    });
  });

  it('Essencial: prévia com as contagens reais do que está guardado (P6, P7)', async () => {
    const user = await newUser({ email: 'essencial@fincontrol.dev' });
    await request(app).post('/api/v1/assets').set(user.auth).send({ name: 'Carro', kind: 'vehicle', value: 4000000, since: '2026-01-10' }).expect(201);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: new Date(FIXED_NOW.getTime() + 30 * DAY_MS) } });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'active', plan: 'essential', billingCycle: 'monthly', proData: { assets: 1, debts: 0, loans: 0, transactions: 0 } });
  });

  it('bloqueado: data e dias até a exclusão', async () => {
    const user = await newUser({ email: 'bloqueado@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: new Date(FIXED_NOW.getTime() - 2 * DAY_MS) } });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ plan: 'blocked', deleteAt: new Date(FIXED_NOW.getTime() + 28 * DAY_MS).toISOString(), daysUntilDelete: 28 });
  });

  it('demo: cortesia implícita, Pro (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    const res = await request(app).get('/api/v1/me/subscription').set(visitor.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'courtesy', plan: 'pro' });
  });

  it('conta antiga sem linha ganha o teste "a partir do lançamento" (P12)', async () => {
    const user = await newUser({ email: 'antiga@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.delete({ where: { userId: user.id } });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'trial', plan: 'pro', trialEndsAt: null, trialDaysLeft: null });
  });

  it('entrar na lista de cortesia vira cortesia; sair dela volta a 7 dias de teste (P8)', async () => {
    const user = await newUser({ email: 'cortesia@fincontrol.dev' });
    await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'courtesy' });
    const outside = buildTestApp({ config: { ...config, COURTESY_EMAILS: [] } }).app;
    const res = await request(outside).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'trial', plan: 'pro', trialDaysLeft: 7 });
  });
});

describe('GET /me/export (LGPD, "Baixar meus dados")', () => {
  beforeEach(resetDb);

  it('baixa um JSON com os dados da própria conta, valores em centavos', async () => {
    const user = await newUser({ email: 'exporta@fincontrol.dev' });
    const other = await newUser({ email: 'outra@fincontrol.dev' });
    await request(app).post('/api/v1/accounts').set(user.auth).send({ name: 'Corrente', type: 'checking', color: '#2563eb', initialBalance: 12345 }).expect(201);
    await request(app).post('/api/v1/accounts').set(other.auth).send({ name: 'Da outra', type: 'checking', color: '#2563eb', initialBalance: 1 }).expect(201);
    const res = await request(app).get('/api/v1/me/export').set(user.auth).expect(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="fincontrol-meus-dados-2026-11-11.json"');
    const body = JSON.parse(res.text) as { accounts: { name: string; initialBalance: number }[]; profile: { id: string } };
    expect(body.profile.id).toBe(user.id);
    expect(body.accounts).toEqual([expect.objectContaining({ name: 'Corrente', initialBalance: 12345 })]);
  });
});
```

(Se o `POST /assets` exigir outro formato, copie o corpo usado em `apps/api/test/assets.test.ts`; o que importa é existir 1 bem. Se o campo do saldo inicial da conta tiver outro nome no modelo Prisma, troque `initialBalance` no `expect`.)

- [ ] **Step 2: Ver falhar**

Run: `npx vitest run test/subscriptions.test.ts` — Expected: FAIL com 404 em `/me/subscription` e `/me/export`.

- [ ] **Step 3: Porta dos avisos e serviço**

`apps/api/src/infra/notifier.ts`:

```ts
/**
 * Avisos por e-mail da assinatura (sub-projeto 24, P5). Sem domínio próprio, os avisos aparecem só dentro do app; esta
 * porta fica pronta para o envio de e-mail quando o domínio existir.
 */
export interface Notifier {
  subscriptionExpired(input: { userId: string; deleteAt: Date }): Promise<void>;
}

export const silentNotifier: Notifier = {
  async subscriptionExpired() {},
};
```

Em `apps/api/src/http/deps.ts`, `import type { Notifier } from '../infra/notifier';` e no tipo:

```ts
  /** Avisos por e-mail da assinatura (P5); sem ele, nada é enviado. */
  notifier?: Notifier;
```

`apps/api/src/modules/subscriptions/subscriptions.service.ts`:

```ts
import type { EffectivePlan, SubscriptionDTO } from '@fincontrol/shared';
import { daysLeft, deleteAtOf, effectivePlan, trialEndFrom, type SubscriptionState } from '../../domain/plans';
import type { Logger } from '../../infra/logger';
import type { Notifier } from '../../infra/notifier';
import type { AuthClaims } from '../../infra/token-verifier';
import type { ProfileService } from '../profile/profile.service';
import type { SubscriptionsRepository } from './subscriptions.repository';

export type SubscriptionsServiceDeps = {
  repo: SubscriptionsRepository;
  profile: Pick<ProfileService, 'deleteAccount'>;
  notifier: Notifier;
  clock: () => Date;
  enforced: boolean;
  courtesyEmails: readonly string[];
  logger: Logger;
};

export type Access = { plan: EffectivePlan; deleteAt: Date | null };

export function createSubscriptionsService(deps: SubscriptionsServiceDeps) {
  /** A linha da conta, criada se faltar (P12) e alinhada com a lista de cortesia (P8). `null` = demo (P10). */
  async function load(claims: AuthClaims): Promise<SubscriptionState | null> {
    if (claims.isAnonymous) return null;
    const now = deps.clock();
    let sub = await deps.repo.find(claims.userId);
    if (!sub) {
      await deps.repo.ensureLegacy(claims.userId, claims.email, now);
      sub = await deps.repo.find(claims.userId);
    }
    const email = claims.email?.trim().toLowerCase() || null;
    if (!sub || !email) return sub;
    const listed = deps.courtesyEmails.includes(email);
    if (listed && sub.status !== 'courtesy') {
      await deps.repo.setCourtesy(claims.userId);
      return { status: 'courtesy', plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null };
    }
    if (!listed && sub.status === 'courtesy') {
      const trialEndsAt = trialEndFrom(now);
      await deps.repo.leaveCourtesy(claims.userId, trialEndsAt);
      deps.logger.info({ userId: claims.userId }, 'conta saiu da lista de cortesia e voltou ao teste');
      return { ...sub, status: 'trial', trialEndsAt };
    }
    return sub;
  }

  return {
    /** O que o middleware usa em toda requisição. Com a chave desligada (P11), nenhuma consulta: Pro, como antes. */
    async access(claims: AuthClaims): Promise<Access> {
      if (!deps.enforced) return { plan: 'pro', deleteAt: null };
      const sub = await load(claims);
      const now = deps.clock();
      return { plan: effectivePlan(sub, now, true), deleteAt: deleteAtOf(sub, now, true) };
    },

    async summary(claims: AuthClaims): Promise<SubscriptionDTO> {
      const sub = await load(claims);
      const now = deps.clock();
      const plan = effectivePlan(sub, now, deps.enforced);
      const deleteAt = deleteAtOf(sub, now, deps.enforced);
      const trialEndsAt = sub?.status === 'trial' ? sub.trialEndsAt : null;
      return {
        status: sub?.status ?? 'courtesy',
        plan,
        billingCycle: sub?.billingCycle ?? null,
        trialEndsAt: trialEndsAt?.toISOString() ?? null,
        trialDaysLeft: trialEndsAt && plan !== 'blocked' ? daysLeft(trialEndsAt, now) : null,
        deleteAt: deleteAt?.toISOString() ?? null,
        daysUntilDelete: deleteAt ? daysLeft(deleteAt, now) : null,
        enforced: deps.enforced,
        proData: plan === 'essential' ? await deps.repo.proDataCounts(claims.userId) : null,
      };
    },
  };
}

export type SubscriptionsService = ReturnType<typeof createSubscriptionsService>;
```

`apps/api/src/modules/subscriptions/subscriptions.routes.ts`:

```ts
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
```

- [ ] **Step 4: Exportação dos dados**

`apps/api/src/modules/profile/data-export.ts`:

```ts
import type { Db } from '../../infra/prisma';

/** BigInt (centavos) vira número no JSON; os centavos do app cabem com folga em `Number`. */
const replacer = (_key: string, value: unknown) => (typeof value === 'bigint' ? Number(value) : value);

/** LGPD ("Baixar meus dados", sub-projeto 24): tudo o que é da conta, sem o que é de outras pessoas. */
export function createDataExporter(db: Db) {
  return {
    async export(userId: string): Promise<string> {
      const where = { userId };
      const [profile, accounts, categories, recurrences, transactions, loans, budgets, goals, goalContributions, debts, debtEvents, assets, assetValuations] =
        await Promise.all([
          db.profile.findUnique({ where: { id: userId }, select: { id: true, name: true, theme: true, createdAt: true } }),
          db.account.findMany({ where }),
          db.category.findMany({ where }),
          db.recurrence.findMany({ where }),
          db.transaction.findMany({ where, orderBy: { dueDate: 'asc' } }),
          db.loan.findMany({ where }),
          db.budget.findMany({ where }),
          db.goal.findMany({ where }),
          db.goalContribution.findMany({ where }),
          db.debt.findMany({ where }),
          db.debtEvent.findMany({ where }),
          db.asset.findMany({ where }),
          db.assetValuation.findMany({ where }),
        ]);
      return JSON.stringify(
        { profile, accounts, categories, recurrences, transactions, loans, budgets, goals, goalContributions, debts, debtEvents, assets, assetValuations },
        replacer,
        2,
      );
    },
  };
}

export type DataExporter = ReturnType<typeof createDataExporter>;
```

Em `apps/api/src/modules/profile/profile.routes.ts`:

```ts
import { todayInSaoPaulo, updateProfileSchema } from '@fincontrol/shared';
import { Router } from 'express';
import { authOf } from '../../http/auth';
import { parse } from '../../http/validate';
import type { DataExporter } from './data-export';
import type { ProfileService } from './profile.service';

export function profileRouter(service: ProfileService, dataExport: DataExporter, clock: () => Date): Router {
```

e, antes do `return r;`:

```ts
  r.get('/export', async (_req, res) => {
    const filename = `fincontrol-meus-dados-${todayInSaoPaulo(clock())}.json`;
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
    res.send(await dataExport.export(authOf(res).userId));
  });
```

- [ ] **Step 5: Container e rotas**

Em `apps/api/src/http/container.ts`, imports:

```ts
import { silentNotifier } from '../infra/notifier';
import { createDataExporter } from '../modules/profile/data-export';
import { createSubscriptionsRepository } from '../modules/subscriptions/subscriptions.repository';
import { createSubscriptionsService } from '../modules/subscriptions/subscriptions.service';
```

depois de `const profile = ...`:

```ts
  const subscriptions = createSubscriptionsService({
    repo: createSubscriptionsRepository(deps.db), profile, notifier: deps.notifier ?? silentNotifier, clock: deps.clock, logger: deps.logger,
    enforced: deps.config.BILLING_ENFORCED, courtesyEmails: deps.config.COURTESY_EMAILS,
  });
  const dataExport = createDataExporter(deps.db);
```

e no objeto devolvido, acrescente `subscriptions, dataExport, clock: deps.clock,` logo depois de `provisioner, profile,`.

Em `apps/api/src/http/routes.ts`:

```ts
import { subscriptionRouter } from '../modules/subscriptions/subscriptions.routes';
```

e troque a primeira linha de `registerRoutes` por (a assinatura antes do perfil):

```ts
  api.use('/me/subscription', subscriptionRouter(c.subscriptions));
  api.use('/me', profileRouter(c.profile, c.dataExport, c.clock));
```

- [ ] **Step 6: Ver passar**

Run: `npx vitest run test/subscriptions.test.ts` e depois `npm test -w @fincontrol/api` na raiz — Expected: PASS em tudo.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src apps/api/test/subscriptions.test.ts
git commit -m "feat(api): resumo da assinatura em /me/subscription e exportação dos dados da conta (sub-projeto 24)"
```

---

### Task 5: Bloqueio, cadeado do Pro e painel sem patrimônio (critérios 2 e 3)

**Files:**
- Create: `apps/api/src/http/access.ts`, `apps/api/test/plans-access.test.ts`
- Modify: `apps/api/src/http/errors.ts`, `apps/api/src/http/problem.ts`, `apps/api/src/http/app.ts`, `apps/api/src/http/routes.ts`, `apps/api/src/modules/reports/reports.routes.ts`, `apps/api/src/modules/dashboard/dashboard.routes.ts`, `apps/api/src/modules/dashboard/dashboard.service.ts`, `packages/shared/src/schemas/dashboard.ts`

**Interfaces:**
- Consumes: `SubscriptionsService.access`, `Access` (Task 4); `PLAN_REQUIRED`, `SUBSCRIPTION_EXPIRED` (Task 2).
- Produces: `class PaymentRequiredError extends AppError` (`status 402`, `extensions`); `AppError.extensions`; `requireActive(service: Pick<SubscriptionsService, 'access'>): RequestHandler`; `requirePro: RequestHandler`; `planOf(res: Response): EffectivePlan`; `dashboard.summary(userId, month?, opts?: { netWorth?: boolean })`; `DashboardSummaryDTO.netWorth?: number`.

- [ ] **Step 1: Testes**

`apps/api/test/plans-access.test.ts`:

```ts
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser, type TestUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const enforced = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: true, COURTESY_EMAILS: ['cortesia@fincontrol.dev'] } }).app;
const off = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: false } }).app;
const later = new Date(FIXED_NOW.getTime() + 30 * DAY_MS);

const PRO_GETS = ['/assistant/status', '/assets', '/net-worth', '/debts', '/loans', '/banks', '/reports/export.pdf?from=2026-11&to=2026-11', '/reports/export.xlsx?from=2026-11&to=2026-11'];

type State = 'trial' | 'essential' | 'pro' | 'expired' | 'courtesy' | 'trial-ended';

async function userIn(app: Express, state: State): Promise<TestUser> {
  const user = await newUser({ email: state === 'courtesy' ? 'cortesia@fincontrol.dev' : `${state}@fincontrol.dev` });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  const data: Record<State, object> = {
    trial: {},
    courtesy: {},
    essential: { status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: later },
    pro: { status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: later },
    expired: { status: 'expired', trialEndsAt: null, expiredAt: new Date(FIXED_NOW.getTime() - DAY_MS) },
    // O cron ainda não passou: o status continua `trial`, mas o teste acabou (Review Focus 1).
    'trial-ended': { trialEndsAt: new Date(FIXED_NOW.getTime() - 1) },
  };
  if (Object.keys(data[state]).length > 0) await testDb.subscription.update({ where: { userId: user.id }, data: data[state] });
  return user;
}

describe('acesso por plano com BILLING_ENFORCED ligada (critério 2)', () => {
  beforeEach(resetDb);

  it.each(['trial', 'pro', 'courtesy'] as const)('%s usa as rotas do Pro e vê o patrimônio no painel', async (state) => {
    const user = await userIn(enforced, state);
    for (const path of PRO_GETS) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).not.toBe(402);
    }
    expect((await request(enforced).get('/api/v1/dashboard/summary').set(user.auth)).body).toHaveProperty('netWorth');
  });

  it('Essencial recebe 402 plan_required nas rotas do Pro e o painel sem patrimônio', async () => {
    const user = await userIn(enforced, 'essential');
    for (const path of PRO_GETS) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).toBe(402);
      expect(res.body, path).toMatchObject({ code: 'plan_required', plan: 'pro', status: 402 });
    }
    // O resto do Essencial continua: relatório na tela, CSV, lançamentos.
    await request(enforced).get('/api/v1/reports?from=2026-11&to=2026-11').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/reports/export.csv?from=2026-11&to=2026-11').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/transactions').set(user.auth).expect(200);
    const summary = await request(enforced).get('/api/v1/dashboard/summary').set(user.auth).expect(200);
    expect(summary.body).not.toHaveProperty('netWorth');
  });

  it.each(['expired', 'trial-ended'] as const)('%s recebe 402 subscription_expired em tudo, exceto as rotas da conta', async (state) => {
    const user = await userIn(enforced, state);
    for (const path of ['/accounts', '/transactions', '/dashboard/summary', '/assets', '/notifications']) {
      const res = await request(enforced).get(`/api/v1${path}`).set(user.auth);
      expect(res.status, path).toBe(402);
      expect(res.body.code, path).toBe('subscription_expired');
      expect(typeof res.body.deleteAt, path).toBe('string');
    }
    await request(enforced).get('/api/v1/me').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/subscription').set(user.auth).expect(200);
    await request(enforced).get('/api/v1/me/export').set(user.auth).expect(200);
    // Só os pares método + rota da lista (Review Focus 3).
    expect((await request(enforced).patch('/api/v1/me').set(user.auth).send({ name: 'Outro' })).status).toBe(402);
    expect((await request(enforced).post('/api/v1/me/export').set(user.auth)).status).toBe(402);
    await request(enforced).delete('/api/v1/me').set(user.auth).expect(204);
  });

  it('a demo é sempre Pro (P10)', async () => {
    const visitor = await newUser({ isAnonymous: true });
    await request(enforced).get('/api/v1/assets').set(visitor.auth).expect(200);
  });
});

describe('BILLING_ENFORCED desligada (critério 3)', () => {
  beforeEach(resetDb);

  it('nada é bloqueado, mesmo com a linha expirada ou Essencial', async () => {
    const expired = await userIn(off, 'expired');
    await request(off).get('/api/v1/accounts').set(expired.auth).expect(200);
    const essential = await userIn(off, 'essential');
    await request(off).get('/api/v1/assets').set(essential.auth).expect(200);
    expect((await request(off).get('/api/v1/dashboard/summary').set(essential.auth)).body).toHaveProperty('netWorth');
  });
});
```

(Confira em `apps/api/src/modules/assistant/assistant.routes.ts` o caminho de uma rota `GET` do assistente; se não for `/status`, troque o primeiro item de `PRO_GETS` por ela. O `/notifications` precisa ser uma rota `GET` que existe; confira em `notifications.routes.ts`.)

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/plans-access.test.ts` — Expected: FAIL (Essencial recebe 200 nas rotas do Pro; expirado recebe 200).

- [ ] **Step 3: Erro 402 com extensões**

Em `apps/api/src/http/errors.ts`, troque a classe base e acrescente a nova:

```ts
export class AppError extends Error {
  readonly status: number;
  readonly title: string;
  readonly errors: FieldError[] | undefined;
  /** Membros extras do problem+json (RFC 9457), ex.: o `code` dos 402 (sub-projeto 24). */
  readonly extensions: Record<string, unknown> | undefined;

  constructor(status: number, title: string, detail?: string, errors?: FieldError[], extensions?: Record<string, unknown>) {
    super(detail ?? title);
    this.status = status;
    this.title = title;
    this.errors = errors;
    this.extensions = extensions;
  }
}
```

```ts
/** Sub-projeto 24: falta plano (`plan_required`) ou a assinatura terminou (`subscription_expired`). */
export class PaymentRequiredError extends AppError {
  constructor(detail: string, extensions: Record<string, unknown>) {
    super(402, 'Assinatura necessária', detail, undefined, extensions);
  }
}
```

Em `apps/api/src/http/problem.ts`:

```ts
function sendProblem(res: Response, status: number, title: string, detail: string, errors?: unknown, extensions?: Record<string, unknown>) {
  res
    .status(status)
    .type('application/problem+json')
    // As extensões vêm antes: nunca trocam os membros padrão.
    .json({ ...(extensions ?? {}), type: 'about:blank', title, status, detail, ...(errors ? { errors } : {}) });
}
```

e no `errorHandler`: `sendProblem(res, err.status, err.title, err.message, err.errors, err.extensions);`

- [ ] **Step 4: Middlewares**

`apps/api/src/http/access.ts`:

```ts
import { PLAN_REQUIRED, SUBSCRIPTION_EXPIRED, type EffectivePlan } from '@fincontrol/shared';
import type { RequestHandler, Response } from 'express';
import type { Access, SubscriptionsService } from '../modules/subscriptions/subscriptions.service';
import { authOf } from './auth';
import { PaymentRequiredError } from './errors';

/** O que a conta bloqueada ainda faz (P4, LGPD): ver o perfil e a assinatura, baixar os dados e excluir a conta. */
function openWhenBlocked(method: string, path: string): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (p === '/me') return method === 'GET' || method === 'DELETE';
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
```

- [ ] **Step 5: Ligar o gate e as rotas**

Em `apps/api/src/http/app.ts`, `import { requireActive } from './access';` e, logo depois do middleware do `provisioner.ensure`:

```ts
  // Sub-projeto 24: plano efetivo e bloqueio (com BILLING_ENFORCED desligada, não consulta nada e libera tudo).
  api.use(requireActive(container.subscriptions));
```

Em `apps/api/src/http/routes.ts`, `import { requirePro } from './access';` e troque as linhas do Pro:

```ts
  api.use('/banks', requirePro, banksRouter(c.bankRates));
  api.use('/loans', requirePro, loansRouter(c.loans));
  api.use('/debts', requirePro, debtsRouter(c.debts));
  api.use('/assets', requirePro, assetsRouter(c.assets));
  api.use('/net-worth', requirePro, netWorthRouter(c.netWorth));
```

```ts
  api.use('/assistant', requirePro, assistantRouter(c.assistant, opts));
```

Em `apps/api/src/modules/reports/reports.routes.ts`, `import { requirePro } from '../../http/access';` e:

```ts
  r.get('/export.xlsx', requirePro, async (req, res) => {
```

```ts
  r.get('/export.pdf', requirePro, async (req, res) => {
```

- [ ] **Step 6: Painel sem patrimônio (P6)**

Em `packages/shared/src/schemas/dashboard.ts`:

```ts
  /** Patrimônio líquido hoje (spec sub-projeto 11, B1 e B9): contas sem cartões + bens − dívidas. Só no Pro (sub-projeto 24, P6). */
  netWorth?: number;
```

Em `apps/api/src/modules/dashboard/dashboard.service.ts`, troque a assinatura de `summary`:

```ts
    async summary(userId: string, month?: YearMonth, opts: { netWorth?: boolean } = {}): Promise<DashboardSummaryDTO> {
```

e o campo `netWorth:` do objeto devolvido por:

```ts
        // B9: o mesmo número de hoje da página do patrimônio, com o crédito dos cartões pagos a mais. Só no Pro (P6).
        ...((opts.netWorth ?? true)
          ? {
              netWorth:
                netWorthBalance
                + debtSources.cards.reduce((sum, c) => sum + cardCreditAt(c, t), 0)
                + assets.reduce((sum, a) => sum + assetValueAt(a.valuations, t), 0)
                - debts.total,
            }
          : {}),
```

Em `apps/api/src/modules/dashboard/dashboard.routes.ts`, `import { planOf } from '../../http/access';` e:

```ts
    res.json(await service.summary(userIdOf(res), month, { netWorth: planOf(res) === 'pro' }));
```

- [ ] **Step 7: Ver passar e conferir a suíte com a chave ligada**

Run (em `apps/api`): `npx vitest run test/plans-access.test.ts` — Expected: PASS.
Run (raiz): `npm test -w @fincontrol/api` — Expected: tudo passa (chave desligada, critério 3).
Run (raiz, Git Bash): `BILLING_ENFORCED=true npm test -w @fincontrol/api` — Expected: tudo passa também (contas de teste nascem em `trial`, que é Pro). O `process.loadEnvFile` não sobrescreve variável que já existe; confirme com um `console.log(loadConfig().BILLING_ENFORCED)` temporário num teste e apague o log depois.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src packages/shared/src/schemas/dashboard.ts apps/api/test/plans-access.test.ts
git commit -m "feat(api): bloqueio sem assinatura, rotas do Pro com 402 e painel sem patrimônio no Essencial (sub-projeto 24)"
```

---

### Task 6: Rotina diária (critério 4)

**Files:**
- Create: `apps/api/test/subscriptions-cron.test.ts`
- Modify: `apps/api/src/modules/subscriptions/subscriptions.repository.ts`, `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/api/src/modules/demo/cron.routes.ts`, `apps/api/src/http/app.ts`, `apps/api/vercel.json`

**Interfaces:**
- Consumes: `GRACE_DAYS`, `DAY_MS` (Task 2); `profile.deleteAccount` (já existe); `Notifier` (Task 4).
- Produces: `repo.expireDue(now: Date): Promise<{ userId: string; expiredAt: Date }[]>`, `repo.expiredBefore(cutoff: Date, limit: number): Promise<string[]>`; `service.runDaily(): Promise<{ enforced: boolean; expired: number; deleted: number; failed: number }>`; rota `GET|POST /api/v1/internal/cron/subscriptions`.

- [ ] **Step 1: Testes**

`apps/api/test/subscriptions-cron.test.ts`:

```ts
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import type { Notifier } from '../src/infra/notifier';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const SECRET = process.env.CRON_SECRET!;
const notified: { userId: string; deleteAt: Date }[] = [];
const notifier: Notifier = { async subscriptionExpired(input) { notified.push(input); } };
const on = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: true }, notifier });
const off = buildTestApp({ config: { ...loadConfig(), BILLING_ENFORCED: false } });
const ago = (days: number) => new Date(FIXED_NOW.getTime() - days * DAY_MS);
const ahead = (days: number) => new Date(FIXED_NOW.getTime() + days * DAY_MS);
const run = (app: typeof on.app) => request(app).get('/api/v1/internal/cron/subscriptions').set('Authorization', `Bearer ${SECRET}`);

async function account(data: object | null, opts: { isAnonymous?: boolean } = {}) {
  const user = await newUser({ isAnonymous: opts.isAnonymous });
  await request(on.app).get('/api/v1/me').set(user.auth).expect(200);
  if (data) await testDb.subscription.update({ where: { userId: user.id }, data });
  return user.id;
}

describe('rotina diária das assinaturas (critério 4)', () => {
  beforeEach(async () => {
    await resetDb();
    notified.length = 0;
  });

  it('expira quem terminou o teste ou o período, com a data do fim, e avisa pela porta; não toca no resto', async () => {
    const trialOver = await account({ trialEndsAt: ago(1) });
    const paidOver = await account({ status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: ago(2) });
    const trialOk = await account({ trialEndsAt: ahead(1) });
    const launchTrial = await account({ trialEndsAt: null });
    const paidOk = await account({ status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: ahead(10) });
    const courtesy = await account({ status: 'courtesy', trialEndsAt: null });

    expect((await run(on.app).expect(200)).body).toMatchObject({ enforced: true, expired: 2, deleted: 0 });
    const status = async (userId: string) => testDb.subscription.findUnique({ where: { userId } });
    expect(await status(trialOver)).toMatchObject({ status: 'expired', expiredAt: ago(1), plan: null });
    expect(await status(paidOver)).toMatchObject({ status: 'expired', expiredAt: ago(2), plan: null, billingCycle: null });
    expect(await status(trialOk)).toMatchObject({ status: 'trial' });
    expect(await status(launchTrial)).toMatchObject({ status: 'trial', trialEndsAt: null });
    expect(await status(paidOk)).toMatchObject({ status: 'active' });
    expect(await status(courtesy)).toMatchObject({ status: 'courtesy' });
    expect(notified.map((n) => n.userId).sort()).toEqual([trialOver, paidOver].sort());
    expect(notified.find((n) => n.userId === trialOver)?.deleteAt).toEqual(ahead(29));
  });

  it('apaga só contas expiradas há mais de 30 dias (29 fica, 31 sai), pela exclusão de conta de sempre', async () => {
    const day29 = await account({ status: 'expired', expiredAt: ago(29) });
    const day31 = await account({ status: 'expired', expiredAt: ago(31) });
    const demo = await account(null, { isAnonymous: true });

    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 1, failed: 0 });
    expect(await testDb.profile.findUnique({ where: { id: day29 } })).not.toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: day31 } })).toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: demo } })).not.toBeNull();
    expect(on.authAdmin.deleted).toContain(day31);
    expect(await testDb.deletedUser.findUnique({ where: { id: day31 } })).not.toBeNull();
  });

  it('uma exclusão que falha não para as outras', async () => {
    await account({ status: 'expired', expiredAt: ago(40) });
    await account({ status: 'expired', expiredAt: ago(35) });
    on.authAdmin.failNext = true;
    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 1, failed: 1 });
  });

  it('com a chave desligada, não faz nada', async () => {
    const id = await account({ status: 'expired', expiredAt: ago(60) });
    expect((await run(off.app).expect(200)).body).toEqual({ enforced: false, expired: 0, deleted: 0, failed: 0 });
    expect(await testDb.profile.findUnique({ where: { id } })).not.toBeNull();
  });

  it('exige o segredo do cron', async () => {
    expect((await request(on.app).get('/api/v1/internal/cron/subscriptions')).status).toBe(401);
    expect((await request(on.app).post('/api/v1/internal/cron/subscriptions').set('Authorization', 'Bearer errado')).status).toBe(401);
  });
});
```

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/subscriptions-cron.test.ts` — Expected: FAIL com 404 na rota.

- [ ] **Step 3: Repositório**

No objeto de `createSubscriptionsRepository`:

```ts
    /** Teste ou período pago que acabou vira `expired`, com o momento em que acabou (a carência conta daí). */
    expireDue(now: Date): Promise<{ userId: string; expiredAt: Date }[]> {
      return db.$queryRaw<{ userId: string; expiredAt: Date }[]>`
        UPDATE "subscriptions"
        SET "status" = 'expired',
            "expired_at" = CASE WHEN "status" = 'trial' THEN "trial_ends_at" ELSE "current_period_end" END,
            "plan" = NULL, "billing_cycle" = NULL, "updated_at" = now()
        WHERE ("status" = 'trial' AND "trial_ends_at" <= ${now})
           OR ("status" = 'active' AND "current_period_end" <= ${now})
        RETURNING "user_id"::text AS "userId", "expired_at" AS "expiredAt"`;
    },
    async expiredBefore(cutoff: Date, limit: number): Promise<string[]> {
      const rows = await db.subscription.findMany({
        where: { status: 'expired', expiredAt: { lt: cutoff } }, select: { userId: true }, orderBy: { expiredAt: 'asc' }, take: limit,
      });
      return rows.map((r) => r.userId);
    },
```

- [ ] **Step 4: Serviço**

Em `subscriptions.service.ts`, importe `DAY_MS` e `GRACE_DAYS` de `../../domain/plans`, declare no topo do arquivo:

```ts
/** Lote pequeno por execução: cada exclusão também chama o Supabase Auth, e a função tem tempo limitado. */
const DELETE_BATCH = 50;
```

e acrescente ao objeto devolvido:

```ts
    /** Rotina diária (P4): expira quem terminou e apaga quem está bloqueado há mais de 30 dias. Desligada, não faz nada. */
    async runDaily(): Promise<{ enforced: boolean; expired: number; deleted: number; failed: number }> {
      if (!deps.enforced) return { enforced: false, expired: 0, deleted: 0, failed: 0 };
      const now = deps.clock();
      const expired = await deps.repo.expireDue(now);
      for (const { userId, expiredAt } of expired) {
        // P5: a porta fica pronta; um aviso que falha nunca impede a rotina.
        await deps.notifier
          .subscriptionExpired({ userId, deleteAt: new Date(expiredAt.getTime() + GRACE_DAYS * DAY_MS) })
          .catch((err: unknown) => deps.logger.error({ err, userId }, 'falha ao avisar o fim da assinatura'));
      }
      const ids = await deps.repo.expiredBefore(new Date(now.getTime() - GRACE_DAYS * DAY_MS), DELETE_BATCH);
      let deleted = 0;
      let failed = 0;
      for (const userId of ids) {
        try {
          await deps.profile.deleteAccount(userId);
          deleted += 1;
          // Só o id: nada de e-mail ou nome no log (spec, rotina diária).
          deps.logger.info({ userId }, 'conta apagada depois de 30 dias sem assinatura');
        } catch (err) {
          failed += 1;
          deps.logger.error({ err, userId }, 'falha ao apagar conta sem assinatura');
        }
      }
      return { enforced: true, expired: expired.length, deleted, failed };
    },
```

- [ ] **Step 5: Rota e agenda**

Em `apps/api/src/modules/demo/cron.routes.ts`, importe `import type { SubscriptionsService } from '../subscriptions/subscriptions.service';`, acrescente `subscriptions: Pick<SubscriptionsService, 'runDaily'>` ao tipo de `deps` e, antes do `return r;`:

```ts
  // Diário às 06:00 de Brasília (sub-projeto 24): expira e apaga contas sem assinatura.
  const subscriptions = guarded(() => deps.subscriptions.runDaily());
  r.get('/subscriptions', subscriptions);
  r.post('/subscriptions', subscriptions);
```

Em `apps/api/src/http/app.ts`, passe `subscriptions: container.subscriptions` no objeto do `cronRouter(...)`.

`apps/api/vercel.json`, no array `crons`:

```json
    { "path": "/api/v1/internal/cron/send-push", "schedule": "0 11 * * *" },
    { "path": "/api/v1/internal/cron/subscriptions", "schedule": "0 9 * * *" }
```

- [ ] **Step 6: Ver passar**

Run: `npx vitest run test/subscriptions-cron.test.ts` e `npm test -w @fincontrol/api` (raiz) — Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src apps/api/vercel.json apps/api/test/subscriptions-cron.test.ts
git commit -m "feat(api): rotina diária que expira assinaturas e apaga contas bloqueadas há mais de 30 dias (sub-projeto 24)"
```

---

### Task 7: Comando de lançamento (P12, critério 9)

**Files:**
- Create: `apps/api/src/modules/subscriptions/launch.ts`, `apps/api/scripts/launch-billing.ts`, `apps/api/test/launch.test.ts`
- Modify: `apps/api/tsconfig.json`

**Interfaces:**
- Consumes: `trialEndFrom` (Task 2); tabelas da Task 1.
- Produces: `prepareLaunch(db: Db, opts: { now: Date; courtesyUserIds: readonly string[]; dryRun?: boolean }): Promise<LaunchResult>` com `LaunchResult = { created: number; courtesy: number; trialsStarted: number; graceRestarted: number }`.

- [ ] **Step 1: Testes**

`apps/api/test/launch.test.ts`:

```ts
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/domain/plans';
import { prepareLaunch } from '../src/modules/subscriptions/launch';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const { app } = buildTestApp();
const LAUNCH = new Date(FIXED_NOW.getTime() + 60 * DAY_MS);
const sub = (userId: string) => testDb.subscription.findUnique({ where: { userId } });

async function account(data: object | null, opts: { isAnonymous?: boolean } = {}) {
  const user = await newUser({ isAnonymous: opts.isAnonymous });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  if (data) await testDb.subscription.update({ where: { userId: user.id }, data });
  return user.id;
}

describe('comando de lançamento (P12, critério 9)', () => {
  beforeEach(resetDb);

  it('dá 7 dias a partir do lançamento a quem tem teste nulo ou vencido, marca a cortesia e cria a linha que faltar', async () => {
    const launchTrial = await account({ trialEndsAt: null });
    const oldTrial = await account({ trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
    const runningTrial = await account({ trialEndsAt: new Date(LAUNCH.getTime() + 3 * DAY_MS) });
    const missing = await account(null);
    await testDb.subscription.delete({ where: { userId: missing } });
    const courtesy = await account({ trialEndsAt: null });
    const paid = await account({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: new Date(LAUNCH.getTime() + DAY_MS) });
    const demo = await account(null, { isAnonymous: true });

    const result = await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [courtesy] });

    const launchEnd = new Date(LAUNCH.getTime() + 7 * DAY_MS);
    expect(result).toEqual({ created: 1, courtesy: 1, trialsStarted: 3, graceRestarted: 0 });
    expect(await sub(launchTrial)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(oldTrial)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(missing)).toMatchObject({ status: 'trial', trialEndsAt: launchEnd });
    expect(await sub(runningTrial)).toMatchObject({ trialEndsAt: new Date(LAUNCH.getTime() + 3 * DAY_MS) });
    expect(await sub(courtesy)).toMatchObject({ status: 'courtesy', trialEndsAt: null });
    expect(await sub(paid)).toMatchObject({ status: 'active' });
    expect(await sub(demo)).toBeNull();
  });

  it('quem já estava bloqueado antes do lançamento (P9 com a chave desligada) tem a carência contada do lançamento', async () => {
    const blocked = await account({ status: 'expired', expiredAt: FIXED_NOW });
    expect((await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] })).graceRestarted).toBe(1);
    expect(await sub(blocked)).toMatchObject({ status: 'expired', expiredAt: LAUNCH });
  });

  it('dry-run conta, mas não grava nada; rodar duas vezes não muda o resultado', async () => {
    const id = await account({ trialEndsAt: null });
    expect((await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [], dryRun: true })).trialsStarted).toBe(1);
    expect(await sub(id)).toMatchObject({ trialEndsAt: null });
    await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] });
    expect(await prepareLaunch(testDb, { now: LAUNCH, courtesyUserIds: [] })).toEqual({ created: 0, courtesy: 0, trialsStarted: 0, graceRestarted: 0 });
  });
});
```

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/launch.test.ts` — Expected: FAIL (módulo `launch` não existe).

- [ ] **Step 3: Implementar**

`apps/api/src/modules/subscriptions/launch.ts`:

```ts
import { trialEndFrom } from '../../domain/plans';
import type { Db, DbClient } from '../../infra/prisma';

export type LaunchResult = { created: number; courtesy: number; trialsStarted: number; graceRestarted: number };

const DRY_RUN = Symbol('dry-run');

/**
 * Passo do lançamento (P12), rodado pelo sub-projeto D antes de ligar BILLING_ENFORCED, tudo numa transação:
 * 1. cria a linha `trial` (data nula) de quem não tem, menos a demo;
 * 2. marca a cortesia (P8) de quem está na lista, mesmo sem ter entrado depois da migration;
 * 3. dá 7 dias a partir do lançamento a todo `trial` com data nula ou já vencida;
 * 4. quem já estava `expired` (P9 com a chave desligada) tem a carência de 30 dias contada do lançamento, para a
 *    rotina não apagar no primeiro dia uma conta que nunca viu o bloqueio.
 */
export async function prepareLaunch(db: Db, opts: { now: Date; courtesyUserIds: readonly string[]; dryRun?: boolean }): Promise<LaunchResult> {
  const run = async (tx: DbClient): Promise<LaunchResult> => {
    const created = await tx.$executeRaw`
      INSERT INTO "subscriptions" ("user_id", "status", "trial_ends_at", "updated_at")
      SELECT p."id", 'trial', NULL, now() FROM "profiles" p
      WHERE p."is_demo" = false
      ON CONFLICT ("user_id") DO NOTHING`;
    const courtesy =
      opts.courtesyUserIds.length === 0
        ? 0
        : (
            await tx.subscription.updateMany({
              where: { userId: { in: [...opts.courtesyUserIds] }, status: { not: 'courtesy' } },
              data: { status: 'courtesy', plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null },
            })
          ).count;
    const trialsStarted = (
      await tx.subscription.updateMany({
        where: { status: 'trial', OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: opts.now } }] },
        data: { trialEndsAt: trialEndFrom(opts.now) },
      })
    ).count;
    const graceRestarted = (
      await tx.subscription.updateMany({ where: { status: 'expired', expiredAt: { lt: opts.now } }, data: { expiredAt: opts.now } })
    ).count;
    return { created, courtesy, trialsStarted, graceRestarted };
  };

  if (!opts.dryRun) return db.$transaction(run);
  let result: LaunchResult | undefined;
  try {
    await db.$transaction(async (tx) => {
      result = await run(tx);
      throw DRY_RUN; // desfaz tudo
    });
  } catch (err) {
    if (err !== DRY_RUN) throw err;
  }
  return result!;
}
```

`apps/api/scripts/launch-billing.ts`:

```ts
/**
 * Lançamento das assinaturas (sub-projeto 24, P12). SÓ RODA NO SUB-PROJETO D, com aprovação do usuário, antes de ligar
 * BILLING_ENFORCED em produção. Sem `--apply`, só mostra o que faria (dry-run).
 *
 *   cd apps/api && node --env-file=../../.secrets/api.production.env --import tsx scripts/launch-billing.ts [--apply]
 */
import { loadConfig } from '../src/config/env';
import { createPrisma } from '../src/infra/prisma';
import { prepareLaunch } from '../src/modules/subscriptions/launch';

const apply = process.argv.includes('--apply');
const config = loadConfig();
const db = createPrisma(config.DATABASE_URL, config.DATABASE_CA_CERT);
try {
  // A cortesia sai do Supabase Auth (o perfil não guarda e-mail); só os ids saem daqui, nunca os e-mails.
  const courtesy =
    config.COURTESY_EMAILS.length === 0
      ? []
      : await db.$queryRaw<{ id: string }[]>`SELECT "id"::text AS id FROM auth.users WHERE lower(btrim("email")) = ANY(${config.COURTESY_EMAILS})`;
  const result = await prepareLaunch(db, { now: new Date(), courtesyUserIds: courtesy.map((r) => r.id), dryRun: !apply });
  console.log(JSON.stringify({ applied: apply, courtesyFound: courtesy.length, ...result }));
} finally {
  await db.$disconnect();
}
```

Em `apps/api/tsconfig.json`, inclua a pasta: `"include": ["src", "test", "scripts", "vitest.config.ts", "prisma.config.ts"]`.

- [ ] **Step 4: Ver passar**

Run: `npx vitest run test/launch.test.ts` e `npm run typecheck` (raiz) — Expected: PASS e sem erros. **Não** rode o script contra produção.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/subscriptions/launch.ts apps/api/scripts apps/api/tsconfig.json apps/api/test/launch.test.ts
git commit -m "feat(api): comando de lançamento das assinaturas, testado e em dry-run por padrão (sub-projeto 24)"
```

---

### Task 8: Web — `ApiError.code`, `onPaymentRequired` e `useSubscription`

**Files:**
- Create: `apps/web/src/features/subscription/api.ts`
- Modify: `apps/web/src/lib/api-client.ts`, `apps/web/src/lib/api-client.test.ts`, `apps/web/src/app/providers.tsx`, `apps/web/src/test/fakes.ts`

**Interfaces:**
- Consumes: `SubscriptionDTO` (Task 2), `GET /me/subscription` (Task 4).
- Produces: `ApiError.code: string | null`; opção `onPaymentRequired?: () => void` em `createApiClient`; `SUBSCRIPTION_KEY = ['subscription']`; `useSubscription()`; `useProLocked(): boolean`; `type ProFeature = 'assistant' | 'netWorth' | 'debts' | 'loans' | 'exports'`; `PRO_SUBSCRIPTION: SubscriptionDTO` em `test/fakes.ts` (rota padrão do `fakeApi`).

- [ ] **Step 1: Teste do cliente**

Em `apps/web/src/lib/api-client.test.ts`, um caso novo (importe `vi` e `ApiError` se o arquivo ainda não importa):

```ts
  it('402: lê o `code` do problem+json e avisa onPaymentRequired (sub-projeto 24)', async () => {
    const onPaymentRequired = vi.fn();
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ title: 'Assinatura necessária', detail: 'Este recurso faz parte do plano Pro.', status: 402, code: 'plan_required', plan: 'pro' }), {
        status: 402, headers: { 'Content-Type': 'application/problem+json' },
      }),
    );
    const api = createApiClient({ baseUrl: 'http://api', getToken: async () => 't', onUnauthorized: vi.fn(), onPaymentRequired, fetchFn });
    const err = await api.get('/assets').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('plan_required');
    expect((err as ApiError).status).toBe(402);
    expect(onPaymentRequired).toHaveBeenCalledTimes(1);
  });
```

Run (em `apps/web`): `npx vitest run src/lib/api-client.test.ts` — Expected: FAIL (`code` indefinido).

- [ ] **Step 2: Implementar no cliente**

Em `apps/web/src/lib/api-client.ts`:

```ts
export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly fieldErrors: FieldError[];
  /** `code` do problem+json, ex.: `plan_required` e `subscription_expired` (sub-projeto 24). */
  readonly code: string | null;

  constructor(status: number, title: string, message: string, fieldErrors: FieldError[] = [], code: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.fieldErrors = fieldErrors;
    this.code = code;
  }
}
```

```ts
type Options = {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  onUnauthorized: () => void;
  /** 402 (sub-projeto 24): a assinatura mudou; quem usa o cliente busca o estado de novo. */
  onPaymentRequired?: () => void;
  fetchFn?: typeof fetch;
};
```

```ts
async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { title?: string; detail?: string; errors?: FieldError[]; code?: unknown };
    return new ApiError(res.status, body.title ?? 'Erro', body.detail ?? body.title ?? 'Algo deu errado.', body.errors ?? [], typeof body.code === 'string' ? body.code : null);
  } catch {
    return new ApiError(res.status, 'Erro', 'Algo deu errado. Tente novamente.');
  }
}
```

Na desestruturação de `createApiClient`, inclua `onPaymentRequired`, e depois de `if (res.status === 401) onUnauthorized();`:

```ts
    if (res.status === 402) onPaymentRequired?.();
```

Em `apps/web/src/app/providers.tsx`, no `createApiClient({...})`, depois de `onUnauthorized`:

```ts
        // Sub-projeto 24: venceu o teste ou o plano com a aba aberta; o AppShell redesenha com o estado novo.
        onPaymentRequired: () => void queryClient.invalidateQueries({ queryKey: ['subscription'] }),
```

Run: `npx vitest run src/lib/api-client.test.ts` — Expected: PASS.

- [ ] **Step 3: Hook e fixture**

`apps/web/src/features/subscription/api.ts`:

```ts
import type { SubscriptionDTO } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';

export const SUBSCRIPTION_KEY = ['subscription'] as const;

/** Recursos do Pro (P2) que aparecem com cadeado no Essencial (P7). */
export type ProFeature = 'assistant' | 'netWorth' | 'debts' | 'loans' | 'exports';

/** Estado da assinatura (sub-projeto 24). A API é quem barra; isto só desenha. */
export function useSubscription() {
  const api = useApi();
  return useQuery({ queryKey: SUBSCRIPTION_KEY, queryFn: () => api.get<SubscriptionDTO>('/me/subscription'), staleTime: 60_000 });
}

/** Cadeado do Pro: só no Essencial. Carregando ou com erro, nada de cadeado (a API continua barrando). */
export function useProLocked(): boolean {
  return useSubscription().data?.plan === 'essential';
}
```

Em `apps/web/src/test/fakes.ts`, acima do `fakeApi`:

```ts
import type { SubscriptionDTO } from '@fincontrol/shared';

/** Assinatura padrão dos testes: Pro, sem faixa nem cadeado (como a chave desligada). */
export const PRO_SUBSCRIPTION: SubscriptionDTO = {
  status: 'courtesy', plan: 'pro', billingCycle: null, trialEndsAt: null, trialDaysLeft: null,
  deleteAt: null, daysUntilDelete: null, enforced: false, proData: null,
};
```

e o começo do `fakeApi` vira:

```ts
export function fakeApi(overrides: Record<string, Handler | unknown> = {}) {
  // O AppShell e as rotas do Pro sempre pedem a assinatura; quem testa planos troca esta rota.
  const routes: Record<string, Handler | unknown> = { 'GET /me/subscription': PRO_SUBSCRIPTION, ...overrides };
```

(o resto da função continua usando `routes`).

- [ ] **Step 4: Rodar a suíte da web**

Run (raiz): `npm test -w @fincontrol/web` e `npm run typecheck` — Expected: tudo passa. Se algum teste antigo contar as chamadas de `api.get` (`toHaveBeenCalledTimes`) numa tela dentro do `AppShell`, a busca da assinatura soma uma: troque a contagem por `toHaveBeenCalledWith` da rota que o teste confere.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib apps/web/src/app/providers.tsx apps/web/src/features/subscription/api.ts apps/web/src/test/fakes.ts
git commit -m "feat(web): estado da assinatura e reação ao 402 da API (sub-projeto 24)"
```

---

### Task 9: Web — cadeado, prévia com contagem e tela de planos (P6, P7)

**Files:**
- Create: `apps/web/src/features/subscription/upgrade-preview.tsx`, `apps/web/src/features/subscription/pro-only.tsx`, `apps/web/src/features/subscription/plans-page.tsx`, `apps/web/src/features/subscription/subscription.test.tsx`
- Modify: `apps/web/src/app/nav.tsx`, `apps/web/src/app/app-shell.tsx`, `apps/web/src/app/routes.tsx`, `apps/web/src/features/reports/reports-page.tsx`, `apps/web/src/features/reports/reports-page.test.tsx`

**Interfaces:**
- Consumes: `useSubscription`, `useProLocked`, `ProFeature`, `PRO_SUBSCRIPTION` (Task 8); `PLANS`, `yearlyPerMonthCents` de `features/site/pricing.ts`.
- Produces: `PRO_COPY: Record<ProFeature, Copy>`; `<UpgradePreview feature={ProFeature} asDialog? />`; `<ProOnly feature={ProFeature}>`; `PlansPage` (default export) na rota `/planos`; `NavItem.pro?: true`.

- [ ] **Step 1: Testes**

`apps/web/src/features/subscription/subscription.test.tsx`:

```tsx
import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { ProOnly } from './pro-only';
import { PRO_COPY } from './upgrade-preview';

const ESSENTIAL: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION, status: 'active', plan: 'essential', billingCycle: 'monthly', enforced: true,
  proData: { assets: 3, debts: 1, loans: 0, transactions: 42 },
};

describe('cadeado do Pro (sub-projeto 24, P7)', () => {
  it('no Essencial, o menu marca os recursos do Pro', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': ESSENTIAL }) });
    const desktop = await screen.findByRole('navigation', { name: 'Principal' });
    expect(await within(desktop).findByRole('link', { name: /Patrimônio.*plano Pro/ })).toBeInTheDocument();
    expect(within(desktop).getByRole('link', { name: /Assistente.*plano Pro/ })).toBeInTheDocument();
    expect(within(desktop).getByRole('link', { name: 'Lançamentos' })).toBeInTheDocument();
  });

  it('no Pro, nenhum cadeado', async () => {
    renderApp(<AppShell />, { path: '/*' });
    const desktop = await screen.findByRole('navigation', { name: 'Principal' });
    expect(await within(desktop).findByRole('link', { name: 'Patrimônio' })).toBeInTheDocument();
  });

  it('a tela do Pro vira a prévia com a contagem real e o "Fazer upgrade"; os dados não aparecem', async () => {
    renderApp(<ProOnly feature="netWorth"><p>conteúdo do patrimônio</p></ProOnly>, {
      api: fakeApi({ 'GET /me/subscription': ESSENTIAL }), extraRoutes: { '/planos': <p>tela de planos</p> },
    });
    expect(await screen.findByRole('heading', { name: 'Patrimônio é do plano Pro' })).toBeInTheDocument();
    expect(screen.getByText('Seus 3 bens continuam guardados. No Pro, está tudo lá.')).toBeInTheDocument();
    expect(screen.queryByText('conteúdo do patrimônio')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Fazer upgrade' }));
    expect(await screen.findByText('tela de planos')).toBeInTheDocument();
  });

  it('a contagem concorda com o número (1 bem, 1 lançamento) e some quando não há nada', () => {
    const one = { assets: 1, debts: 0, loans: 0, transactions: 1 };
    expect(PRO_COPY.netWorth.count(one)).toBe('Seu bem continua guardado. No Pro, está tudo lá.');
    expect(PRO_COPY.exports.count(one)).toBe('Seu lançamento vira um relatório em PDF e uma planilha com as análises.');
    expect(PRO_COPY.debts.count(one)).toBeNull();
  });

  it('no Pro, mostra a tela de verdade', async () => {
    renderApp(<ProOnly feature="netWorth"><p>conteúdo do patrimônio</p></ProOnly>);
    expect(await screen.findByText('conteúdo do patrimônio')).toBeInTheDocument();
  });
});
```

Em `apps/web/src/features/reports/reports-page.test.tsx`, um caso novo (use o mesmo ajudante de `fakeApi` e de `renderApp` dos casos de download do arquivo; importe `PRO_SUBSCRIPTION` de `../../test/fakes` e `within` se faltar):

```tsx
  it('no Essencial, PDF e Excel têm cadeado e abrem a prévia; o CSV continua (sub-projeto 24)', async () => {
    const client = api({ 'GET /me/subscription': { ...PRO_SUBSCRIPTION, plan: 'essential', status: 'active', enforced: true, proData: { assets: 0, debts: 0, loans: 0, transactions: 12 } } });
    renderApp(<ReportsPage />, { api: client });
    await userEvent.click(await screen.findByRole('button', { name: /Baixar PDF.*plano Pro/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Exportar relatórios é do plano Pro' });
    expect(within(dialog).getByText('Seus 12 lançamentos viram um relatório em PDF e uma planilha com as análises.')).toBeInTheDocument();
    expect(client.download).not.toHaveBeenCalledWith('/reports/export.pdf', expect.anything());
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Baixar CSV' }));
    expect(client.download).toHaveBeenCalledWith('/reports/export.csv', expect.anything());
  });
```

(Se o ajudante do arquivo tiver outro nome que `api`, use o dele.)

Run (em `apps/web`): `npx vitest run src/features/subscription src/features/reports` — Expected: FAIL (componentes não existem).

- [ ] **Step 2: Prévia**

`apps/web/src/features/subscription/upgrade-preview.tsx`:

```tsx
import type { ProDataCountsDTO } from '@fincontrol/shared';
import { FileText, Gem, HandCoins, Landmark, Lock, Sparkles, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { IconTile } from '../../components/ui/icon-tile';
import { PALETTE } from '../../lib/palette';
import { useSubscription, type ProFeature } from './api';

type Copy = { name: string; icon: LucideIcon; tone: string; pitch: string; count: (c: ProDataCountsDTO) => string | null };

const KEPT = 'No Pro, está tudo lá.';

/** Textos da prévia (P7): o que o recurso faria com os dados da pessoa, só com contagens (P6). */
export const PRO_COPY: Record<ProFeature, Copy> = {
  netWorth: {
    name: 'Patrimônio', icon: Gem, tone: PALETTE.grape,
    pitch: 'Contas, bens e dívidas num número só, mês a mês, para ver se você está ficando mais rico.',
    count: ({ assets: n }) => (n === 0 ? null : n === 1 ? `Seu bem continua guardado. ${KEPT}` : `Seus ${n} bens continuam guardados. ${KEPT}`),
  },
  debts: {
    name: 'Dívidas', icon: HandCoins, tone: PALETTE.pink,
    pitch: 'Cada dívida com o saldo de hoje, os acordos e um plano de quitação que mostra a ordem e o tempo.',
    count: ({ debts: n }) => (n === 0 ? null : n === 1 ? `Sua dívida continua guardada. ${KEPT}` : `Suas ${n} dívidas continuam guardadas. ${KEPT}`),
  },
  loans: {
    name: 'Empréstimos', icon: Landmark, tone: PALETTE.indigo,
    pitch: 'A taxa real de cada empréstimo e financiamento, comparada com a dos bancos no Banco Central.',
    count: ({ loans: n }) => (n === 0 ? null : n === 1 ? `Seu empréstimo continua guardado. ${KEPT}` : `Seus ${n} empréstimos continuam guardados. ${KEPT}`),
  },
  assistant: {
    name: 'Assistente', icon: Sparkles, tone: PALETTE.lime,
    pitch: 'Pergunte em português sobre o seu dinheiro e lance gastos conversando.',
    count: ({ transactions: n }) => (n === 0 ? null : n === 1 ? 'O assistente lê o seu lançamento para responder.' : `O assistente lê os seus ${n} lançamentos para responder.`),
  },
  exports: {
    name: 'Exportar relatórios', icon: FileText, tone: PALETTE.teal,
    pitch: 'Relatório em PDF e planilha do Excel com as análises do período, prontos para guardar ou mandar.',
    count: ({ transactions: n }) =>
      n === 0 ? null : n === 1 ? 'Seu lançamento vira um relatório em PDF e uma planilha com as análises.' : `Seus ${n} lançamentos viram um relatório em PDF e uma planilha com as análises.`,
  },
};

/** "É do plano Pro" com a prévia e o "Fazer upgrade" (P7). `asDialog`: sem o título, que o diálogo já mostra. */
export function UpgradePreview({ feature, asDialog = false }: { feature: ProFeature; asDialog?: boolean }) {
  const { data } = useSubscription();
  const copy = PRO_COPY[feature];
  const count = data?.proData ? copy.count(data.proData) : null;
  return (
    <section aria-labelledby={asDialog ? undefined : 'pro-titulo'} className="mx-auto flex max-w-lg flex-col items-center gap-4 py-6 text-center">
      {!asDialog && (
        <>
          <IconTile icon={copy.icon} color={copy.tone} size="lg" />
          <h1 id="pro-titulo" className="font-display text-2xl font-bold tracking-[-0.02em]">
            {copy.name} é do plano Pro
          </h1>
        </>
      )}
      <p className="text-muted">{copy.pitch}</p>
      {count && <p className="rounded-[var(--radius-control)] bg-primary-soft px-4 py-3 text-sm font-semibold">{count}</p>}
      <Link
        to="/planos"
        className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-brand px-6 font-semibold text-brand-fg transition-transform active:scale-[0.98]"
      >
        <Lock aria-hidden className="h-4 w-4" strokeWidth={2} />
        Fazer upgrade
      </Link>
    </section>
  );
}
```

(Confira se `PALETTE` tem `grape`, `pink`, `indigo`, `lime` e `teal` — o `nav.tsx` já usa todas — e se o `IconTile` aceita `size="lg"`, como na folha "Mais".)

`apps/web/src/features/subscription/pro-only.tsx`:

```tsx
import type { ReactNode } from 'react';
import { ListSkeleton } from '../../components/ui/states';
import { useSubscription, type ProFeature } from './api';
import { UpgradePreview } from './upgrade-preview';

/** Tela do Pro: no Essencial, a prévia (P7); carregando, o esqueleto (sem disparar um 402 à toa); com erro, a tela. */
export function ProOnly({ feature, children }: { feature: ProFeature; children: ReactNode }) {
  const subscription = useSubscription();
  if (subscription.isPending) return <ListSkeleton />;
  if (subscription.data?.plan === 'essential') return <UpgradePreview feature={feature} />;
  return <>{children}</>;
}
```

- [ ] **Step 3: Tela de planos**

`apps/web/src/features/subscription/plans-page.tsx`:

```tsx
import { Check } from 'lucide-react';
import { PageHeader } from '../../components/ui/page-header';
import { formatBRL } from '../../lib/format';
import { PLANS, yearlyPerMonthCents } from '../site/pricing';
import { useSubscription } from './api';

/** Planos dentro do app (sub-projeto 24). O pagamento chega no próximo sub-projeto (Mercado Pago). */
export default function PlansPage() {
  const { data } = useSubscription();
  return (
    <div className="grid gap-6">
      <PageHeader title="Planos" />
      {data?.status === 'trial' && data.trialDaysLeft !== null && (
        <p className="text-muted">Você está no teste do Pro: {data.trialDaysLeft === 1 ? 'falta 1 dia' : `faltam ${data.trialDaysLeft} dias`}.</p>
      )}
      <ul className="grid gap-4 md:grid-cols-2">
        {PLANS.map((plan) => (
          <li key={plan.id} className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel">
            <h2 className="font-display text-xl font-bold">{plan.name}</h2>
            <p className="tabular text-3xl font-extrabold">
              {formatBRL(plan.monthlyCents)} <span className="text-sm font-semibold text-muted">por mês</span>
            </p>
            <p className="text-sm text-muted">
              Ou {formatBRL(plan.yearlyCents)} por ano ({formatBRL(yearlyPerMonthCents(plan))} por mês).
            </p>
            <ul className="grid gap-2">
              {plan.features.map((f) => (
                <li key={f} className="flex items-start gap-2 text-sm">
                  <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={2.25} />
                  {f}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
        A assinatura pelo app chega em breve.
      </p>
    </div>
  );
}
```

(Confira a prop do `PageHeader` em `components/ui/page-header.tsx`; se o título tiver outro nome, use o dele.)

- [ ] **Step 4: Menu, rotas e relatórios**

`apps/web/src/app/nav.tsx`: no tipo, `export type NavItem = { to: string; label: string; icon: LucideIcon; tone: string; bar?: true; pro?: true };` e acrescente `pro: true` nos itens `/emprestimos`, `/dividas`, `/patrimonio` e `/assistente`.

`apps/web/src/app/app-shell.tsx`: importe `Lock` do `lucide-react` e `useProLocked` de `../features/subscription/api`. Crie, acima de `MoreSheet`:

```tsx
/** Cadeado do Pro no menu (sub-projeto 24, P7); o leitor de tela ouve "plano Pro". */
function ProMark({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <>
      <Lock aria-hidden className="ml-auto h-3.5 w-3.5 text-muted" strokeWidth={2} />
      <span className="sr-only">(plano Pro)</span>
    </>
  );
}
```

Em `MoreSheet`, `const locked = useProLocked();`, desestruture `pro` no `map` e coloque `<ProMark show={locked && !!pro} />` logo depois de `{label}`. No `AppShell`, `const locked = useProLocked();`, desestruture `pro` no `NAV_ITEMS.map` do menu do computador e coloque `<ProMark show={locked && !!pro} />` depois de `{label}`.

`apps/web/src/app/routes.tsx`: importe `ProOnly` de `../features/subscription/pro-only` e acrescente o lazy:

```tsx
const PlansPage = lazy(() => import('../features/subscription/plans-page'));
```

e troque as rotas do Pro, acrescentando `/planos`:

```tsx
      { path: 'emprestimos', element: page(<ProOnly feature="loans"><LoansPage /></ProOnly>) },
      { path: 'emprestimos/:id', element: page(<ProOnly feature="loans"><LoanDetailPage /></ProOnly>) },
      { path: 'dividas', element: page(<ProOnly feature="debts"><DebtsPage /></ProOnly>) },
      { path: 'dividas/plano', element: page(<ProOnly feature="debts"><PayoffPage /></ProOnly>) },
      { path: 'dividas/:id', element: page(<ProOnly feature="debts"><DebtDetailPage /></ProOnly>) },
      { path: 'patrimonio', element: page(<ProOnly feature="netWorth"><NetWorthPage /></ProOnly>) },
```

```tsx
      { path: 'assistente', element: page(<ProOnly feature="assistant"><AssistantPage /></ProOnly>) },
      { path: 'planos', element: page(<PlansPage />) },
```

`apps/web/src/features/reports/reports-page.tsx`: importe `Lock` do `lucide-react`, `Dialog` de `../../components/ui/dialog`, `useProLocked` de `../subscription/api` e `UpgradePreview`, `PRO_COPY` de `../subscription/upgrade-preview`. Em `DownloadButtons`:

```tsx
  const locked = useProLocked();
  const [preview, setPreview] = useState(false);
  const proDownload = (kind: 'pdf' | 'xlsx') => (locked ? setPreview(true) : download(kind));
```

troque os `onClick` do PDF e do Excel por `() => proDownload('pdf')` e `() => proDownload('xlsx')`, e dentro de cada um desses dois botões, depois do texto:

```tsx
        {locked && (
          <>
            <Lock aria-hidden className="h-3.5 w-3.5" strokeWidth={2} />
            <span className="sr-only">(plano Pro)</span>
          </>
        )}
```

e no fim do fragmento:

```tsx
      {preview && (
        <Dialog open onOpenChange={(o) => !o && setPreview(false)} title={`${PRO_COPY.exports.name} é do plano Pro`}>
          <UpgradePreview feature="exports" asDialog />
        </Dialog>
      )}
```

- [ ] **Step 5: Ver passar**

Run (em `apps/web`): `npx vitest run src/features/subscription src/features/reports src/app` — Expected: PASS. Depois `npm test -w @fincontrol/web`, `npm run lint` e `npm run typecheck` na raiz.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): cadeado do Pro no menu e nos relatórios, prévia com a contagem dos dados e tela de planos (sub-projeto 24)"
```

---

### Task 10: Web — faixa do teste e tela de bloqueio

**Files:**
- Create: `apps/web/src/features/subscription/trial-banner.tsx`, `apps/web/src/features/subscription/blocked-screen.tsx`, `apps/web/src/features/subscription/blocked.test.tsx`
- Modify: `apps/web/src/app/app-shell.tsx`

**Interfaces:**
- Consumes: `useSubscription` (Task 8), `PlansPage` (Task 9), `DeleteAccountDialog` (`features/profile/delete-account-dialog.tsx`), `saveFile` (`features/reports/api.ts`), `GET /me/export` (Task 4).
- Produces: `<TrialBanner days={number} />`, `<BlockedScreen subscription={SubscriptionDTO} />`, `formatDayMonth(iso: string): string`.

- [ ] **Step 1: Testes**

`apps/web/src/features/subscription/blocked.test.tsx`:

```tsx
import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { formatDayMonth } from './blocked-screen';

const BLOCKED: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION, status: 'expired', plan: 'blocked', enforced: true,
  deleteAt: '2026-12-31T15:00:00.000Z', daysUntilDelete: 12,
};
const TRIAL: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'trial', enforced: true, trialEndsAt: '2026-12-09T15:00:00.000Z', trialDaysLeft: 5 };

describe('faixa do teste e bloqueio (sub-projeto 24)', () => {
  it('no teste, a faixa mostra os dias que faltam', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': TRIAL }) });
    expect(await screen.findByText('Teste do Pro: faltam 5 dias')).toBeInTheDocument();
  });

  it('com a chave desligada, sem faixa', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': { ...TRIAL, enforced: false } }) });
    await screen.findAllByRole('link', { name: 'Painel' });
    expect(screen.queryByText(/Teste do Pro/)).not.toBeInTheDocument();
  });

  it('bloqueada: a tela some com o app e mostra a data, os dias e as três saídas', async () => {
    const api = fakeApi({ 'GET /me/subscription': BLOCKED, 'GET /me/export': new Blob(['{}'], { type: 'application/json' }) });
    renderApp(<AppShell />, { path: '/*', api });
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
    expect(screen.getByText('Seus dados ficam guardados até 31/12 (faltam 12 dias).')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Principal' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Escolher plano' })).toHaveAttribute('href', '/planos');

    await userEvent.click(screen.getByRole('button', { name: 'Baixar meus dados' }));
    expect(api.download).toHaveBeenCalledWith('/me/export');

    await userEvent.click(screen.getByRole('button', { name: 'Excluir minha conta' }));
    expect(await screen.findByRole('dialog', { name: 'Excluir sua conta' })).toBeInTheDocument();
  });

  it('a assinatura buscada de novo (depois de um 402) troca para a tela de bloqueio sem recarregar', async () => {
    let state: SubscriptionDTO = PRO_SUBSCRIPTION;
    const { queryClient } = renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': () => state }) });
    await screen.findAllByRole('link', { name: 'Painel' });
    state = BLOCKED;
    await queryClient.invalidateQueries({ queryKey: ['subscription'] });
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
  });

  it('data no fuso de São Paulo', () => {
    expect(formatDayMonth('2027-01-01T02:00:00.000Z')).toBe('31/12');
  });
});
```

(O `jsdom` não tem `URL.createObjectURL`: se o `saveFile` quebrar neste teste, copie para cá o mesmo `vi.stubGlobal`/`Object.defineProperty` que o `reports-page.test.tsx` usa nos downloads.)

Run (em `apps/web`): `npx vitest run src/features/subscription/blocked.test.tsx` — Expected: FAIL.

- [ ] **Step 2: Faixa**

`apps/web/src/features/subscription/trial-banner.tsx`:

```tsx
import { Sparkles } from 'lucide-react';
import { Link } from 'react-router';

/** Faixa discreta do teste (sub-projeto 24). */
export function TrialBanner({ days }: { days: number }) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-banana-soft py-1.5 pl-3.5 pr-1.5 text-sm ring-1 ring-banana/60">
      <Sparkles aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span className="mr-auto whitespace-nowrap font-semibold">Teste do Pro: {days === 1 ? 'falta 1 dia' : `faltam ${days} dias`}</span>
      <Link to="/planos" className="whitespace-nowrap rounded-full px-3 py-1 font-semibold underline-offset-2 hover:underline">
        Ver planos
      </Link>
    </div>
  );
}
```

- [ ] **Step 3: Tela de bloqueio**

`apps/web/src/features/subscription/blocked-screen.tsx`:

```tsx
import { todayInSaoPaulo, type SubscriptionDTO } from '@fincontrol/shared';
import { Download, LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Logo } from '../../components/ui/logo';
import { useApi } from '../../lib/api-context';
import { useAuth } from '../auth/auth-context';
import { DeleteAccountDialog } from '../profile/delete-account-dialog';
import { saveFile } from '../reports/api';

/** "31/12": o dia em São Paulo, como o resto do app. */
export function formatDayMonth(iso: string): string {
  const [, month, day] = todayInSaoPaulo(new Date(iso)).split('-');
  return `${day}/${month}`;
}

/** Conta sem plano (P4, P5): o aviso de exclusão aparece aqui, dentro do app, com as três saídas. */
export function BlockedScreen({ subscription }: { subscription: SubscriptionDTO }) {
  const api = useApi();
  const { signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const days = subscription.daysUntilDelete ?? 0;

  async function downloadData() {
    setBusy(true);
    try {
      saveFile(await api.download('/me/export'), `fincontrol-meus-dados-${todayInSaoPaulo()}.json`);
      toast.success('Seus dados foram baixados.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível baixar agora.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-8 px-5 py-8 md:py-16">
      <Logo />
      <section aria-labelledby="bloqueio-titulo" className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel md:p-8">
        <h1 id="bloqueio-titulo" className="font-display text-3xl font-bold tracking-[-0.02em]">
          Sua assinatura terminou
        </h1>
        {subscription.deleteAt && (
          <p className="text-muted">
            Seus dados ficam guardados até {formatDayMonth(subscription.deleteAt)} ({days === 1 ? 'falta 1 dia' : `faltam ${days} dias`}).
          </p>
        )}
        <p className="text-muted">Escolha um plano para continuar de onde parou. Depois dessa data, a conta e os dados são apagados.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link
            to="/planos"
            className="inline-flex h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-brand-fg transition-transform active:scale-[0.98] sm:col-span-2"
          >
            Escolher plano
          </Link>
          <Button variant="secondary" loading={busy} onClick={downloadData}>
            <Download aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Baixar meus dados
          </Button>
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Excluir minha conta
          </Button>
        </div>
      </section>
      <Button variant="ghost" className="self-center" onClick={() => void signOut()}>
        <LogOut aria-hidden className="h-4 w-4" strokeWidth={1.75} />
        Sair
      </Button>
      {confirmDelete && <DeleteAccountDialog onClose={() => setConfirmDelete(false)} />}
    </main>
  );
}
```

(Confira se o `Button` tem as variantes `secondary`, `danger` e `ghost` em `components/ui/button.tsx`; a tela de perfil já usa `danger` e `ghost`. Confira também se `todayInSaoPaulo` aceita ser chamado sem argumento, como em `reports-page.tsx`.)

- [ ] **Step 4: Ligar no `AppShell`**

Em `apps/web/src/app/app-shell.tsx`, junte `lazy` e `Suspense` ao import de `react` e importe:

```tsx
import { ListSkeleton } from '../components/ui/states';
import { useSubscription } from '../features/subscription/api';
import { BlockedScreen } from '../features/subscription/blocked-screen';
import { TrialBanner } from '../features/subscription/trial-banner';

const PlansPage = lazy(() => import('../features/subscription/plans-page'));
```

No `AppShell`, depois do bloco que ajusta `shownPath` e do `useProLocked()` da Task 9 (todos os hooks antes de qualquer `return`):

```tsx
  const subscription = useSubscription().data;
  if (subscription?.plan === 'blocked') {
    // Bloqueada (P4): só a tela de bloqueio e a de planos, sem o menu do app.
    if (pathname === '/planos') {
      return (
        <main className="mx-auto w-full max-w-4xl px-5 py-8 md:px-10">
          <Suspense fallback={<ListSkeleton />}>
            <PlansPage />
          </Suspense>
          <Link to="/" className="mt-6 inline-block font-semibold underline underline-offset-2">
            Voltar
          </Link>
        </main>
      );
    }
    return <BlockedScreen subscription={subscription} />;
  }
  const trialDays = subscription?.enforced && subscription.status === 'trial' ? subscription.trialDaysLeft : null;
```

e no `<header>`, logo antes do `<div className={cn('ml-auto', ...)}>` do sino:

```tsx
          {trialDays != null && (
            <div className="order-last w-full sm:order-none sm:w-auto">
              <TrialBanner days={trialDays} />
            </div>
          )}
```

- [ ] **Step 5: Ver passar**

Run (em `apps/web`): `npx vitest run src/features/subscription src/app` — Expected: PASS. Depois `npm test -w @fincontrol/web`, `npm run lint`, `npm run typecheck` na raiz.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): faixa do teste do Pro e tela de bloqueio com baixar dados e excluir conta (sub-projeto 24)"
```

---

### Task 11: E2E com a chave ligada, celular e computador (critério 6)

**Files:**
- Create: `e2e/tests/subscription-db.ts`, `e2e/tests/planos.spec.ts`
- Modify: `e2e/playwright.config.ts`, `e2e/package.json`

**Interfaces:**
- Consumes: tudo das Tasks 1–10.
- Produces: `currentUserId(page): Promise<string>`, `setPlan(userId, plan: 'essential' | 'pro' | 'expired'): Promise<void>`.

- [ ] **Step 1: Dependência e ambiente**

Em `e2e/package.json`, `devDependencies`: `"pg": "^8.23.1"` e `"@types/pg": "^8.23.1"`; rode `npm install` na raiz.

Em `e2e/playwright.config.ts`, no `apiEnv`:

```ts
  // Sub-projeto 24: o E2E roda com as regras dos planos ligadas (contas novas em teste, que é Pro).
  BILLING_ENFORCED: 'true',
```

- [ ] **Step 2: Ajudantes**

`e2e/tests/subscription-db.ts`:

```ts
import type { Page } from '@playwright/test';
import pg from 'pg';

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgresql://fincontrol:fincontrol@localhost:5435/fincontrol_test';

/** O id da conta logada, da sessão do Supabase guardada no navegador. */
export function currentUserId(page: Page): Promise<string> {
  return page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? '';
      if (/^sb-.+-auth-token$/.test(key)) return (JSON.parse(localStorage.getItem(key) ?? '{}') as { user: { id: string } }).user.id;
    }
    throw new Error('Sem sessão no navegador');
  });
}

/** Troca o plano direto no banco de teste (o pagamento chega no próximo sub-projeto). */
export async function setPlan(userId: string, plan: 'essential' | 'pro' | 'expired'): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    if (plan === 'expired') {
      await client.query(
        `UPDATE subscriptions SET status = 'expired', plan = NULL, billing_cycle = NULL, trial_ends_at = NULL,
           current_period_end = NULL, expired_at = now() - interval '18 days' WHERE user_id = $1`,
        [userId],
      );
    } else {
      await client.query(
        `UPDATE subscriptions SET status = 'active', plan = $2, billing_cycle = 'monthly',
           current_period_end = now() + interval '30 days', expired_at = NULL WHERE user_id = $1`,
        [userId, plan],
      );
    }
  } finally {
    await client.end();
  }
}
```

- [ ] **Step 3: Testes**

`e2e/tests/planos.spec.ts`:

```ts
import { expect, test, type Page } from '@playwright/test';
import { signUp, uniqueEmail } from './helpers';
import { currentUserId, setPlan } from './subscription-db';

const SIZES = [
  { name: 'celular 360', width: 360, height: 780 },
  { name: 'celular 390', width: 390, height: 844 },
  { name: 'computador 1440', width: 1440, height: 900 },
];

/** A folha "Mais" no celular, o menu lateral no computador. */
async function menuLink(page: Page, name: RegExp) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole('navigation', { name: 'Principal (celular)' }).getByRole('button', { name: 'Mais' }).click();
    return page.getByRole('navigation', { name: 'Mais telas' }).getByRole('link', { name });
  }
  return page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name });
}

async function addCar(page: Page) {
  await page.goto('/patrimonio');
  await page.getByRole('button', { name: 'Novo bem' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Novo bem' });
  await dialog.getByLabel('Nome').fill('Carro');
  await dialog.getByLabel('Tipo').selectOption('vehicle');
  await dialog.getByLabel('Valor hoje').fill('4000000');
  await dialog.getByLabel('Desde quando você tem').fill('2025-06-01');
  await dialog.getByRole('button', { name: 'Salvar bem' }).click();
  await expect(dialog).toBeHidden();
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('teste → Essencial (cadeado e prévia) → Pro de volta, com os dados guardados', async ({ page }) => {
      await signUp(page, { name: 'Pedro Planos', email: uniqueEmail('planos') });
      await expect(page.getByText('Teste do Pro: faltam 7 dias')).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await addCar(page);

      await setPlan(await currentUserId(page), 'essential');
      await page.goto('/');
      await expect(page.getByText(/Patrimônio líquido:/)).toHaveCount(0);
      await expect(await menuLink(page, /Patrimônio.*plano Pro/)).toBeVisible();
      await page.goto('/patrimonio');
      await expect(page.getByRole('heading', { name: 'Patrimônio é do plano Pro' })).toBeVisible();
      await expect(page.getByText('Seu bem continua guardado. No Pro, está tudo lá.')).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('link', { name: 'Fazer upgrade' }).click();
      await expect(page).toHaveURL('/planos');
      await expect(page.getByRole('heading', { name: 'Planos', exact: true })).toBeVisible();

      await setPlan(await currentUserId(page), 'pro');
      await page.goto('/patrimonio');
      await expect(page.getByRole('article', { name: 'Carro' })).toContainText('40.000,00');
    });

    test('bloqueada: aviso com os dias, baixar os dados e excluir a conta', async ({ page }) => {
      await signUp(page, { name: 'Bruna Bloqueio', email: uniqueEmail('bloqueio') });
      await setPlan(await currentUserId(page), 'expired');
      await page.goto('/lancamentos');
      await expect(page.getByRole('heading', { name: 'Sua assinatura terminou' })).toBeVisible();
      await expect(page.getByText(/Seus dados ficam guardados até \d\d\/\d\d \(faltam 12 dias\)\./)).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);

      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Baixar meus dados' }).click();
      expect((await download).suggestedFilename()).toMatch(/^fincontrol-meus-dados-\d{4}-\d{2}-\d{2}\.json$/);

      await page.getByRole('button', { name: 'Excluir minha conta' }).click();
      const dialog = page.getByRole('dialog', { name: 'Excluir sua conta' });
      await dialog.getByLabel('Digite EXCLUIR para confirmar').fill('EXCLUIR');
      await dialog.getByRole('button', { name: 'Excluir definitivamente' }).click();
      await expect(page).toHaveURL(/\/entrar/);
    });
  });
}

test('a demo é sempre Pro, sem faixa nem cadeado (P10)', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('button', { name: 'Experimentar sem cadastro' }).click();
  await expect(page.getByText('Criar conta de verdade')).toBeVisible();
  await expect(page.getByText(/Teste do Pro/)).toHaveCount(0);
  await page.goto('/patrimonio');
  await expect(page.getByRole('heading', { name: 'Patrimônio é do plano Pro' })).toHaveCount(0);
});
```

("faltam 12 dias": 30 − 18 do `setPlan('expired')`.)

- [ ] **Step 4: Rodar o E2E inteiro**

Run (raiz, banco local de pé): `npm run test:e2e` — Expected: os testes novos passam e **todos os antigos continuam passando** com a chave ligada (a faixa do teste agora aparece no cabeçalho; se algum teste antigo de layout a 360 px quebrar por isso, conserte o layout da faixa, não o teste).

- [ ] **Step 5: Conferência visual**

Com `npm run dev:api` (`.env` com `BILLING_ENFORCED=true`) e `npm run dev -w @fincontrol/web`, abra a faixa, o cadeado, a prévia, a tela de planos e a tela de bloqueio a 360, 390 e 1440 px (portais "FinControl Mobile" e "FinControl Desktop" do Maestri ou o Playwright MCP) e guarde as capturas em `docs/screenshots/sp24/`. Siga o `DESIGN.md` (tokens, `tabular-nums` nos números).

- [ ] **Step 6: Commit**

```bash
git add e2e package-lock.json docs/screenshots/sp24
git commit -m "test(e2e): planos com a chave ligada no celular e no computador, bloqueio e volta ao Pro (sub-projeto 24)"
```

---

### Task 12: Site com Essencial e Pro, sem "Grátis" (critério 7) — ADIADA para o sub-projeto do lançamento

> **Decisão do usuário (2026-12-02):** esta tarefa NÃO é executada no sub-projeto 24. O site só passa a anunciar os planos pagos e o teste de 7 dias quando a cobrança existir (sub-projeto D), para não prometer um teste que, com `BILLING_ENFORCED` desligada, viraria Pro sem prazo. O texto abaixo fica como referência para o sub-projeto D.

**Files:**
- Modify: `apps/web/src/features/site/pricing.ts`, `apps/web/src/features/site/plans.tsx`, `apps/web/src/features/site/faq-data.ts`, `apps/web/src/features/site/hero.tsx`, `apps/web/src/features/site/final-cta.tsx`, `apps/web/src/features/site/marquee.tsx`, `apps/web/index.html`, `apps/web/src/features/site/seo.test.ts`, `apps/web/src/features/site/plans-faq.test.tsx`, `apps/web/src/features/site/hero-marquee.test.tsx`, `e2e/tests/site.spec.ts`

**Interfaces:**
- Produces: `PLANS` com `id: 'essential' | 'pro'` e os centavos de P1; `TRIAL_DAYS_LABEL = '7 dias grátis do Pro'`.

- [ ] **Step 1: Testes primeiro**

Em `apps/web/src/features/site/seo.test.ts`, troque o terceiro caso por:

```ts
  it('o JSON-LD é válido, com as ofertas mensais de pricing.ts (sem plano grátis) e as mesmas perguntas do site', () => {
    const blocks = [...doc.querySelectorAll('script[type="application/ld+json"]')];
    expect(blocks).toHaveLength(1);
    const nodes = JSON.parse(blocks[0]!.textContent ?? '') as LdNode[];

    const app = nodes.find((n) => n['@type'] === 'SoftwareApplication')!;
    expect(app.offers!.map((o) => [o.name, o.price, o.priceCurrency])).toEqual(
      PLANS.map((p) => [p.name, (p.monthlyCents / 100).toFixed(2), 'BRL']),
    );
    expect(PLANS.every((p) => p.monthlyCents > 0)).toBe(true);

    const faq = nodes.find((n) => n['@type'] === 'FAQPage')!;
    expect(faq.mainEntity!.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(FAQ.map((f) => [f.question, f.answer]));
  });
```

Em `apps/web/src/features/site/plans-faq.test.tsx`, troque `const complete = ...` por `const pro = PLANS.find((p) => p.id === 'pro')!;` e os três casos de `describe('planos')` por:

```tsx
  it('mostra Essencial e Pro com os preços de pricing.ts e os 7 dias grátis, sem plano grátis', async () => {
    await renderSite();
    expect(PLANS.map((p) => p.name)).toEqual(['Essencial', 'Pro']);
    expect(screen.getByText('7 dias grátis do Pro')).toBeInTheDocument();
    expect(screen.queryByText('Grátis')).not.toBeInTheDocument();
    expect(screen.queryByText('Hoje todos os recursos estão liberados de graça.')).not.toBeInTheDocument();
    const card = screen.getByRole('article', { name: pro.name });
    expect(norm(within(card).getByTestId('preco-pro').textContent)).toContain(norm(formatBRL(1999)));
    for (const f of pro.features) expect(within(card).getByText(f)).toBeInTheDocument();
  });

  it('a chave troca mensal ↔ anual, pelo clique e pelas setas do teclado', async () => {
    await renderSite();
    const group = screen.getByRole('radiogroup', { name: 'Forma de pagamento' });
    const price = () => screen.getByTestId('preco-pro').textContent ?? '';
    expect(price()).toMatch(/por mês/);
    await userEvent.click(within(group).getByRole('radio', { name: /Anual/ }));
    expect(price()).toMatch(/por ano/);
    expect(norm(price())).toContain(norm(formatBRL(19990)));
    await userEvent.keyboard('{ArrowLeft}');
    expect(price()).toMatch(/por mês/);
  });

  it('os botões dos planos levam ao cadastro com o teste', async () => {
    await renderSite();
    const card = screen.getByRole('article', { name: pro.name });
    expect(within(card).getByRole('link', { name: 'Começar teste grátis' })).toHaveAttribute('href', '/entrar?modo=cadastro');
  });
```

Em `apps/web/src/features/site/hero-marquee.test.tsx`, troque `/Criar conta grátis/` por `/Começar teste grátis/`. Em `e2e/tests/site.spec.ts`, leia o teste `'a chave dos planos troca o preço do Completo'` inteiro e: renomeie para `'a chave dos planos troca o preço do Pro'`, troque `preco-complete` por `preco-pro`, e troque o clique em `'Experimentar o Completo'` (que esperava a demo) pelo link `'Começar teste grátis'` do cartão do Pro, esperando a URL `/entrar?modo=cadastro`; mantenha o que ele confere da chave mensal/anual.

Run (em `apps/web`): `npx vitest run src/features/site` — Expected: FAIL.

- [ ] **Step 2: `pricing.ts`**

```ts
/**
 * Planos e preços (sub-projeto 24, P1 e P2). Trocar um preço é mudar uma linha aqui: o JSON-LD do `index.html` é
 * conferido contra este arquivo por teste. A cobrança chega no sub-projeto do pagamento (Mercado Pago).
 */
export const PRICES_ARE_PROVISIONAL = false;

/** P3: toda conta nova começa com o Pro por 7 dias. */
export const TRIAL_DAYS_LABEL = '7 dias grátis do Pro';

export type Billing = 'monthly' | 'yearly';

export type Plan = {
  id: 'essential' | 'pro';
  name: string;
  tagline: string;
  /** Valores em centavos, como todo dinheiro no FinControl. */
  monthlyCents: number;
  yearlyCents: number;
  features: string[];
  highlight: boolean;
};

export const PLANS: Plan[] = [
  {
    id: 'essential',
    name: 'Essencial',
    tagline: 'Tudo do dia a dia, para nunca mais perder uma conta.',
    monthlyCents: 1099,
    yearlyCents: 10990,
    features: [
      'Contas, cartões e faturas',
      'Lançamentos, recorrências, categorias, subcategorias e tags',
      'Orçamento e metas',
      'Calendário e avisos de vencimento no celular',
      'Importação de extrato (OFX e CSV)',
      'Resumo do mês e relatórios na tela',
      'App instalável no celular',
    ],
    highlight: false,
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'Tudo do Essencial e as ferramentas para ir além.',
    monthlyCents: 1999,
    yearlyCents: 19990,
    features: [
      'Tudo do Essencial',
      'Assistente com IA',
      'Relatórios em PDF e Excel, com as análises',
      'Patrimônio',
      'Dívidas com plano de quitação',
      'Empréstimos com a comparação do Banco Central',
    ],
    highlight: true,
  },
];
```

(mantenha `yearlyPerMonthCents` e `freeMonthsOnYearly` como estão; com 1099/10990 e 1999/19990 os dois planos dão 2 meses de graça. Se nada mais usar `PRICES_ARE_PROVISIONAL` depois do Step 3, apague a constante.)

- [ ] **Step 3: `plans.tsx`**

- Importe `Link` de `react-router` e `TRIAL_DAYS_LABEL`; remova `useSiteDemo`, `Sparkles`, `Button` e `PRICES_ARE_PROVISIONAL` se ficarem sem uso.
- No `PlanCard`, apague `free` e `demo`; `cents` = `billing === 'monthly' ? plan.monthlyCents : plan.yearlyCents`; `suffix` = `billing === 'monthly' ? 'por mês' : 'por ano'`; `note` = o texto anual/mensal atual sem o ramo grátis. Troque o `<Button>` do fim por:

```tsx
        <Link
          to="/entrar?modo=cadastro"
          className={cn(
            'inline-flex h-14 w-full items-center justify-center rounded-full px-7 text-base font-semibold transition-transform active:scale-[0.98]',
            plan.highlight ? 'bg-text text-surface' : 'bg-brand text-brand-fg',
          )}
        >
          Começar teste grátis
        </Link>
```

(confira que `bg-text` e `text-surface` existem nos tokens do `index.css`; senão use as classes da variante `dark` do `Button`).
- No `Pricing`, o título vira `<span className="font-extralight">Barato de verdade,</span> <span className="font-extrabold">7 dias grátis para testar.</span>` e o bloco `PRICES_ARE_PROVISIONAL && (...)` é trocado por:

```tsx
          <span className="mt-6 rounded-full bg-banana-soft px-3.5 py-1.5 text-xs font-semibold text-text ring-1 ring-banana/60">
            {TRIAL_DAYS_LABEL}
          </span>
```

- [ ] **Step 4: Textos, FAQ e JSON-LD**

- `hero.tsx` e `final-cta.tsx`: "Criar conta grátis" → "Começar teste grátis".
- `marquee.tsx`: `'Comece grátis'` → `'7 dias grátis'`.
- `faq-data.ts`, primeira pergunta:

```ts
  {
    question: 'Quanto custa o FinControl?',
    answer:
      'O Essencial custa R$ 10,99 por mês e o Pro, R$ 19,99 (no anual, você ganha 2 meses). Toda conta nova começa com 7 dias grátis do Pro, e a demo funciona sem cadastro.',
  },
```

- `index.html`: o comentário acima do JSON-LD vira `<!-- Dados estruturados: bloco de dados, não é executado, então a CSP (script-src 'self') não o bloqueia. As ofertas são as mensais de pricing.ts (conferido por teste). -->`; `offers` vira:

```json
          "offers": [
            { "@type": "Offer", "name": "Essencial", "price": "10.99", "priceCurrency": "BRL" },
            { "@type": "Offer", "name": "Pro", "price": "19.99", "priceCurrency": "BRL" }
          ]
```

e a primeira pergunta do `FAQPage` recebe a mesma pergunta e resposta do `faq-data.ts`.
- Procure o que sobrou: Grep por `Grátis|grátis|Completo` em `apps/web/src`, `apps/web/index.html` e `apps/web/public` e ajuste textos de plano que ainda falem em plano grátis (o "Experimentar sem cadastro" da demo continua). Termos e privacidade não citam preço; se citarem, ajuste.

- [ ] **Step 5: Ver passar e medir**

Run: `npm test -w @fincontrol/web`, `npm run lint`, `npm run typecheck`, `npm run test:e2e` (raiz) — Expected: PASS.
Lighthouse do site (critério 7): `npm run build -w @fincontrol/web && npm run preview -w @fincontrol/web -- --port 4174` e rode o Lighthouse (Chrome DevTools MCP `lighthouse_audit`, ou `npx lighthouse http://localhost:4174/ --preset=desktop` e com `--form-factor=mobile`) — Expected: 95 ou mais em Performance, Acessibilidade, Boas práticas e SEO, no celular e no computador. Anote os números no relatório.

- [ ] **Step 6: Commit**

```bash
git add apps/web e2e/tests/site.spec.ts
git commit -m "feat(site): planos Essencial e Pro com 7 dias grátis do Pro, sem plano grátis, e JSON-LD conferido (sub-projeto 24)"
```

---

### Task 13: HANDOFF e passos de produção

**Files:**
- Modify: `docs/HANDOFF.md`

- [ ] **Step 1: Registrar o sub-projeto**

No topo de `docs/HANDOFF.md`, no mesmo formato das seções dos sub-projetos anteriores, uma seção "Sub-projeto 24 — Planos e acesso" com:
- o que entrou (assinatura, plano efetivo, 402, rotina diária, porta `Notifier`, comando de lançamento, exportação dos dados, telas, site) e os arquivos principais;
- números de testes (shared, API, web, E2E) da última rodada;
- **passos que pedem o usuário antes do merge** (padrão do projeto, PROJECT_CONTEXT): aplicar a migration `20261202120000_planos_e_acesso` em produção (`cd apps/api && node --env-file=../../.secrets/api.production.env ../../node_modules/prisma/build/index.js migrate deploy`), e cadastrar na Vercel (API, produção) `BILLING_ENFORCED=false` e `COURTESY_EMAILS` com o e-mail do usuário e o da Juliana; nas prévias, `BILLING_ENFORCED=true`;
- o cron novo (`/internal/cron/subscriptions`, 09:00 UTC) e que, com a chave desligada, ele não faz nada;
- **para o sub-projeto D**: rodar `scripts/launch-billing.ts` em dry-run, conferir os números, rodar com `--apply`, e só então ligar `BILLING_ENFORCED=true`;
- o que o site passa a dizer (preços e "7 dias grátis do Pro") enquanto a cobrança ainda não existe.

- [ ] **Step 2: Verificação final**

Run (raiz): `npm run lint && npm run typecheck && npm test && npm run test:e2e` — Expected: tudo verde. Cole os totais no HANDOFF.

- [ ] **Step 3: Commit**

```bash
git add docs/HANDOFF.md
git commit -m "docs: registro do sub-projeto 24 e os passos de produção (migration, variáveis e lançamento)"
```

---

## Pontos de atenção (para o Orquestrador e o revisor)

1. **Não existia exportação dos dados da conta.** A spec cita "a exportação dos próprios dados (LGPD)" e o botão "Baixar meus dados" como se já existissem; o plano cria `GET /me/export` (JSON com tudo da conta) na Task 4.
2. **Cortesia na migration:** o perfil não guarda e-mail e a lista está numa variável de ambiente, então a migration só cria `trial` com data nula. A cortesia é marcada no primeiro acesso (API) e pelo comando de lançamento (por `auth.users`, só ids). Sair da lista volta a 7 dias de teste em vez de bloquear (decisão do plano: um erro de configuração não pode levar à exclusão da conta do usuário).
3. **Carência e P9 antes do lançamento:** quem recria a conta com a chave desligada nasce `expired` com a data de hoje; o comando de lançamento reinicia essa data no lançamento para a rotina não apagar a conta no primeiro dia (Task 7).
4. **A migration lê `auth.users`** (bloco protegido por `to_regclass`) para o histórico de teste das contas existentes; o teste da Task 1 usa a estrutura real de produção, obtida por `pg_dump --schema-only` (sem dados). Se o classificador bloquear o `pg_dump`, o usuário roda as duas linhas.
5. **O site anuncia preços antes de a cobrança existir** (pedido da spec): com a chave desligada em produção, quem se cadastrar usa tudo; o comando de lançamento dá os 7 dias a todos.
