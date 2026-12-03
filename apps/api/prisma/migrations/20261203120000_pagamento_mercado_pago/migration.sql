-- Sub-projeto 25: pagamento com Mercado Pago. Só acrescenta: nenhuma linha existente muda.

-- M5: conta nova esperando o cartão ou o Pix. (ADD VALUE dentro da transação da migration é aceito no Postgres 12+,
-- desde que o valor novo não seja usado na mesma transação: nada abaixo usa.)
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'incomplete' BEFORE 'trial';

CREATE TYPE "PaymentMethod" AS ENUM ('card', 'pix');

ALTER TABLE "subscriptions"
    ADD COLUMN "pending_plan" "PaidPlan",
    ADD COLUMN "pending_cycle" "BillingCycle",
    ADD COLUMN "payment_method" "PaymentMethod",
    ADD COLUMN "card_last4" TEXT,
    ADD COLUMN "canceled_at" TIMESTAMPTZ,
    -- M11: só os 4 últimos dígitos, nunca mais que isso.
    ADD CONSTRAINT "subscriptions_card_last4_check" CHECK ("card_last4" IS NULL OR "card_last4" ~ '^[0-9]{4}$');

-- Os avisos acham a conta pela assinatura do Mercado Pago.
CREATE INDEX "subscriptions_provider_ref_idx" ON "subscriptions"("provider_ref");

-- M9: um aviso processado uma vez só.
CREATE TABLE "billing_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("id")
);

-- Mesmo padrão das outras tabelas: a API (dona) ignora RLS; anon/authenticated ficam sem policy.
ALTER TABLE "billing_events" ENABLE ROW LEVEL SECURITY;
