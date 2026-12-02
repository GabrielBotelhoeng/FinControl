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
    "updated_at" TIMESTAMPTZ NOT NULL,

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
