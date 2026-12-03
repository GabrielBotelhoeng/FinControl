# Pagamento com Mercado Pago (sub-projeto 25) — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ligar a cobrança real do Mercado Pago ao sistema de planos do SP24: cartão (mensal e anual, com renovação automática) e Pix (só anual), com o estado de `subscriptions` mudado pelos avisos do Mercado Pago, tudo atrás de `BILLING_ENFORCED` e testado no sandbox.

**Architecture:** um cliente HTTP próprio (`infra/mercadopago-client.ts`, com `fetch` injetável como o do Banco Central) fala com `/preapproval`, `/authorized_payments` e `/v1/orders`. Um módulo `modules/billing` (repositório, serviço, rotas) cuida de assinar, Pix, trocar plano, cancelar e trocar cartão. O aviso `POST /api/v1/billing/webhook` confere o `x-signature`, grava o evento em `billing_events` e **busca o recurso no Mercado Pago** antes de mudar qualquer coisa, sob a `lockProfile` do SP24. A conta nova nasce `incomplete` (com a chave ligada) e fica na tela "Escolha seu plano" até cadastrar o cartão (vira `trial`) ou pagar o Pix (vira `active`). A web usa o Card Payment Brick (`@mercadopago/sdk-react`) e mostra o QR code do Pix.

**Tech Stack:** Express 5, Prisma 7 (Postgres 17), Zod 4, Vitest + Supertest (API contra Postgres real, Mercado Pago falso), React 19 + TanStack Query 5 + Testing Library, `@mercadopago/sdk-react` 1.2.0, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-02-fincontrol-sp25-pagamento-mercado-pago-design.md` (M1–M11, critérios de aceite 1–10). Reaproveita o SP24: `docs/superpowers/specs/2026-12-02-fincontrol-sp24-planos-e-acesso-design.md`.

## O que a documentação oficial (consultada em 2026-12-02) muda ou detalha na spec

Fontes: context7 `/websites/mercadopago_br_developers_pt` e `/mercadopago/sdk-nodejs`, e as páginas de developers do Mercado Pago Brasil (Assinaturas, Webhooks, Checkout API via Orders, Bricks, contas e cartões de teste).

1. **Pix pela API de Orders (`POST /v1/orders`), não por `/v1/payments` (muda M4).** No sandbox, só a API de Orders aprova um Pix de teste (`payer.first_name = "APRO"`: o pedido nasce `action_required`/`waiting_transfer` e passa sozinho para pago). Com `/v1/payments`, o Pix de teste nunca é aprovado, e o critério 2 ficaria impossível de ensaiar. O aviso do Pix passa a ser o tópico `order` (`GET /v1/orders/{id}`), e o QR code vem em `transactions.payments[0].payment_method.qr_code` e `qr_code_base64`. A chamada exige `X-Idempotency-Key`. O código vale entre 30 minutos e 30 dias; usamos 30 minutos (`expiration_time: "PT30M"`).
2. **Assinatura no sandbox exige usuários de teste dos dois lados.** O vendedor é a conta de teste da aplicação (as credenciais de teste das aplicações novas já começam com `APP_USR`), e o `payer_email` do `/preapproval` precisa ser de um **comprador de teste**. Senão o Mercado Pago recusa ("usuários inválidos": não se mistura real com teste). Por isso a API ganha `MP_TEST_PAYER_EMAIL` (só no desenvolvimento e nas prévias, **nunca** em produção): quando existe, substitui o e-mail da conta no pagador e põe `first_name: "APRO"` no Pix.
3. **Avisos:** os tópicos que importam são `subscription_preapproval` (assinatura criada ou alterada), `subscription_authorized_payment` (cada cobrança da assinatura, `GET /authorized_payments/{id}`) e `order` (Pix). O tópico `payment` também chega nas cobranças da assinatura, mas é ignorado (a cobrança é lida pelo `authorized_payment`). O `x-signature` vem como `ts=<segundos>,v1=<hex>`. O manifesto é `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, com o `data.id` da **query string** (em minúsculas se tiver letras, como o `ORD01…` das orders) e cada par omitido quando o valor não veio. A conta é um HMAC-SHA256 com a **assinatura secreta** da aplicação (Suas integrações → Webhooks), comparado em tempo constante. O SDK oficial usa tolerância de 300 s para o `ts`, e usamos a mesma. O Mercado Pago espera resposta em até 22 s; senão, reenvia a cada 15 minutos. O painel tem URL de teste e URL de produção separadas.
4. **Cancelar, trocar cartão, mudar valor e frequência** são todos `PUT /preapproval/{id}` (`status`, `card_token_id`, `auto_recurring.transaction_amount`/`currency_id`/`frequency`/`frequency_type`). O status de cancelamento aparece escrito `canceled` num trecho e `cancelled` em outro: o cliente **envia `cancelled`** e **aceita as duas** grafias na leitura. O ensaio confirma (Task 13).
5. **Trocar de ciclo (mensal ↔ anual)** é um `PUT` com `frequency`. A referência da API aceita esse campo, mas nenhum guia mostra isso numa assinatura já autorizada. Se o sandbox recusar, a API devolve 422 "Não foi possível mudar o plano agora" e a troca de ciclo passa a pedir o cartão de novo (nova assinatura com `start_date` no fim do período). O ensaio decide; o plano implementa o `PUT`.
6. **SDK Node oficial (`mercadopago` 3.6.2) ou `fetch` direto: `fetch` direto.** O SDK cobre as chamadas, mas são só seis (criar, ler e alterar assinatura, ler cobrança, criar e ler order). O padrão do projeto é cliente próprio com `fetch` injetável (`bcb-client.ts`, `ai-client.ts`), que deixa os testes sem rede e não põe dependência nova na função da Vercel. A conferência do `x-signature` são 20 linhas com `node:crypto`, seguindo o algoritmo do `WebhookSignatureValidator` do SDK.
7. **Card Payment Brick no React:** `@mercadopago/sdk-react` 1.2.0 (aceita React 19). Usa `initMercadoPago(publicKey, { locale: 'pt-BR' })` e `<CardPayment initialization={{ amount }} customization={{ paymentMethods: { minInstallments: 1, maxInstallments: 1, types: { excluded: ['debit_card', 'prepaid_card'] } } }} onSubmit={(formData, additionalData) => …} />`. O `formData.token` é o `card_token` de uso único, e o `additionalData.lastFourDigits` dá o final do cartão para o Perfil (M11). O Brick carrega `https://sdk.mercadopago.com/js/v2` e campos seguros em iframes.
8. **CSP:** a documentação não publica uma lista fechada. O ponto de partida (guia de segurança dos Bricks e o que o SDK carrega) é: `script-src https://sdk.mercadopago.com https://www.mercadopago.com https://http2.mlstatic.com`; `frame-src https://*.mercadopago.com https://*.mercadolibre.com` (hoje não há `frame-src`, então ele cai no `default-src 'self'` e **bloquearia** o Brick); `connect-src https://api.mercadopago.com https://*.mercadopago.com https://*.mercadolibre.com`; `img-src https://*.mercadopago.com https://http2.mlstatic.com`; e `font-src https://http2.mlstatic.com`. A Task 11 fecha a lista lendo as violações no console da prévia.
9. **Cartões de teste:** titular `APRO` aprova, `OTHE` recusa (erro geral), `FUND` dá saldo insuficiente e `SECU` dá código de segurança inválido; CPF `12345678909`. O `/preapproval` com `status: authorized` faz uma validação do cartão (estornada) e falha na hora se o cartão for recusado.
10. **As prévias usam o banco de produção** (HANDOFF: variáveis carregadas de `.secrets/`). O ensaio de ponta a ponta precisa de URL pública para os avisos, então roda na prévia, e a prévia só funciona com a migration aplicada no banco de produção. A migration é aditiva (valor novo de enum, colunas nulas, tabela nova), mas **aplicá-la continua pedindo a aprovação do usuário** (Task 13, passo 1).

## Global Constraints

- Preços (P1 do SP24): Essencial **1099** (mensal) e **10990** (anual) centavos; Pro **1999** e **19990**. Ao Mercado Pago vão em reais (`cents / 100`, duas casas). Dinheiro nunca em `float` no banco.
- Teste: **7 dias** do Pro, só com o cartão cadastrado (M5); primeira cobrança com `start_date` = fim do teste. Um teste por e-mail (`trial_history`, P9).
- `incomplete` (M5): conta nova com a chave ligada; bloqueada com a tela "Escolha seu plano"; apagada **30 dias** depois da criação, pela rotina diária.
- Cartão: mensal e anual, `/preapproval` com `status: authorized`, `external_reference` = id da conta, `frequency` 1 ou 12 `months`, `currency_id: BRL`.
- Pix: **só anual**, pagamento único pela API de Orders (item 1 acima), sem teste; faixa **7 dias** antes do fim.
- Webhook: público, fora do `requireAuth` e do rate limit; `x-signature` conferido; o corpo **nunca** é verdade (só o id do evento e o tipo); o recurso é buscado no Mercado Pago; cada evento é processado uma vez (`billing_events`); a mudança de estado acontece sob `lockProfile`.
- Rotas de pagamento (`POST /billing/*`) liberadas para conta bloqueada (`incomplete`/`expired`).
- Mensagens ao usuário em português, sem detalhe técnico: "Cartão recusado. Confira os dados ou use outro cartão." e "O pagamento está indisponível agora. Tente de novo em alguns minutos."
- **Nenhum dado de cartão** no banco, nos logs ou no git (só o id da assinatura ou da order e os 4 últimos dígitos). Nunca logar o corpo da requisição nem a resposta inteira do Mercado Pago; nos logs, só status HTTP, ids e códigos de erro.
- Credenciais só em variáveis de ambiente (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `MP_TEST_PAYER_EMAIL` na API; `VITE_MP_PUBLIC_KEY` na web). **De teste** no desenvolvimento, nos testes e nas prévias; as de produção só no lançamento. Elas nunca passam pelo chat.
- `BILLING_ENFORCED` desligada: o app se comporta como hoje. A conta nova continua nascendo `trial`, como no SP24, e a suíte atual passa sem mudança nos testes com a chave desligada. Sem `MP_ACCESS_TOKEN`, as rotas de pagamento respondem 503 e a web mostra "pagamento indisponível".
- Testes da API **sem rede**: o Mercado Pago é um falso injetado em `AppDeps.mercadoPago`; o cliente HTTP é testado com `fetch` falso.
- Migration testada contra a **estrutura** de produção num Postgres descartável; **nunca aplicada em produção sem aprovação** do usuário.
- Paridade celular/computador: tudo validado a **360, 390 e 1440 px**.
- Commits convencionais em português citando o sub-projeto 25. Sem push (o DevOps faz PR e merge).

## Review Focus

1. **Excluir a conta com a assinatura do cartão ativa** (pela LGPD, `DELETE /me`, ou pela rotina diária). A spec não fala disso. Esperado: a assinatura é cancelada no Mercado Pago **antes** de apagar. Se o Mercado Pago não responder, a exclusão pedida pela pessoa falha com "tente de novo" (nada apagado), e a da rotina conta como falha e é tentada no dia seguinte. Nenhuma conta apagada continua sendo cobrada. Testes na Task 7.
2. **Aviso do Pix chegando duas vezes, ou dois Pix pagos** (a pessoa gerou dois QR codes e pagou os dois, ou o Mercado Pago reenviou). Esperado: cada order paga soma 12 meses **uma vez só**, a partir do fim do período atual (pagar dois anos dá dois anos). Teste na Task 8 (mesma order duas vezes, com ids de evento diferentes, soma 12 meses uma vez; duas orders somam 24 meses).
3. **Aviso forjado ou de outra conta:** a assinatura confere, mas o recurso buscado é de outra conta, de outra assinatura (`provider_ref` diferente) ou tem valor que não bate com o preço. Esperado: nada muda, a resposta é 200 (para o Mercado Pago não reenviar) e fica um log com os ids. Testes na Task 8.
4. **Duas assinaturas ao mesmo tempo** (dois toques em "Assinar", ou duas abas). Esperado: só uma assinatura é criada no Mercado Pago; a segunda requisição espera a primeira (trava da conta durante a chamada) e recebe "Sua conta já tem um plano"; o teste de 7 dias é dado uma vez só, e quem tinha direito a ele não perde. Teste na Task 5.
5. **Mercado Pago fora do ar no meio do aviso.** Esperado: 500, o evento fica sem `processed_at`, e o reenvio do Mercado Pago processa normalmente (não é tratado como repetido). Teste na Task 8.

**Tolerância de cobrança (decisão do usuário, 2026-12-02, aprovada junto com o plano):** o Mercado Pago cobra "no dia" e o aviso chega depois, e ele tenta de novo quando a cobrança é recusada (M6). Por isso, a assinatura do cartão em vigor (`trial` ou `active`, com `payment_method = card`, `provider_ref` e `canceled_at` nulo) só bloqueia **3 dias** (`BILLING_GRACE_DAYS`) depois de `trial_ends_at`/`current_period_end`. Pix e assinatura cancelada bloqueiam no instante, como antes. A carência de 30 dias para apagar a conta conta a partir do fim da tolerância. Testes na Task 2 (`effectivePlan` e `deleteAtOf`) e na Task 4 (rotina diária).

---

## Estrutura de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `apps/api/src/config/env.ts` (modificar) | `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `MP_TEST_PAYER_EMAIL`. |
| `apps/api/prisma/schema.prisma` (modificar) | `incomplete`, `PaymentMethod`, colunas novas em `Subscription`, `BillingEvent`. |
| `apps/api/prisma/migrations/20261203120000_pagamento_mercado_pago/migration.sql` (criar) | Enum, colunas, índice, `billing_events`, RLS. |
| `packages/shared/src/schemas/subscription.ts` (modificar) | `incomplete`, `PaymentMethod`, `PLAN_PRICES_CENTS`, `CYCLE_MONTHS`, `planFromPrice`, `BillingDTO`, `PixChargeDTO`, schemas das rotas. |
| `apps/api/src/domain/plans.ts` (modificar) | `incomplete` no plano efetivo, `addMonthsUtc`, `PIX_RENEWAL_NOTICE_DAYS`. |
| `apps/api/src/infra/mercadopago-client.ts` (criar) | Cliente HTTP do Mercado Pago (`fetch` injetável) e `MercadoPagoError`. |
| `apps/api/src/infra/mercadopago-signature.ts` (criar) | Conferência do `x-signature`. |
| `apps/api/src/modules/subscriptions/subscriptions.repository.ts` (modificar) | `incomplete` na conta nova (chave ligada), campos novos no `SELECT`, exclusão de `incomplete` com 30 dias. |
| `apps/api/src/modules/subscriptions/subscriptions.service.ts` (modificar) | `billing` no resumo. |
| `apps/api/src/modules/billing/billing.repository.ts` (criar) | Escritas da cobrança sob `lockProfile` e `billing_events`. |
| `apps/api/src/modules/billing/billing.service.ts` (criar) | Assinar, Pix, trocar plano, cancelar, trocar cartão, cancelar antes de excluir e avisos. |
| `apps/api/src/modules/billing/billing.routes.ts` (criar) | `POST /billing/*` e o webhook. |
| `apps/api/src/http/access.ts`, `app.ts`, `routes.ts`, `container.ts`, `deps.ts`, `errors.ts` (modificar) | Liberação das rotas de pagamento, webhook fora do `requireAuth`, ligação do cliente, `ServiceUnavailableError`. |
| `apps/api/src/modules/profile/profile.service.ts`, `provisioning.ts` (modificar) | Cancelar no Mercado Pago antes de excluir; `incomplete` só com a chave ligada. |
| `apps/api/test/helpers/fakes.ts`, `test/helpers/db.ts` (modificar) | `fakeMercadoPago()`, `signWebhook()`, `billing_events` no `TRUNCATE`. |
| `apps/api/test/billing.test.ts`, `test/billing-webhook.test.ts` (criar) | Testes das rotas e dos avisos. |
| `apps/web/src/lib/mercadopago.ts` (criar) | Chave pública e `initMercadoPago` uma vez. |
| `apps/web/src/features/subscription/*` (criar/modificar) | `billing-api.ts`, `card-form.tsx`, `checkout.tsx`, `pix-charge.tsx`, `plans-page.tsx`, `subscription-panel.tsx`, `pix-renewal-banner.tsx`, `app-plans.ts`, `api.ts`. |
| `apps/web/src/app/app-shell.tsx` (modificar) | `incomplete` → "Escolha seu plano" no lugar do app; faixa do Pix. |
| `apps/web/src/features/profile/profile-page.tsx` (modificar) | Seção "Assinatura". |
| `apps/web/src/features/legal/privacy-page.tsx` (modificar) | Linha do Mercado Pago (M11). |
| `apps/web/vercel.json` (modificar) | CSP com os domínios do Mercado Pago. |
| `e2e/tests/helpers.ts`, `e2e/tests/subscription-db.ts`, `e2e/tests/planos.spec.ts` (modificar) | Conta nova `incomplete` no E2E. |
| `docs/HANDOFF.md` (modificar) | Registro, credenciais e o ensaio no sandbox. |

Comandos (na raiz do floor `C:/Users/botel/OneDrive/Desktop/.maestri/floors/fincontrol--featpagamento-mercado-pago`): `npm run db:up`, `npm test -w @fincontrol/api`, `npm test -w @fincontrol/web`, `npm test -w @fincontrol/shared`, `npm run lint`, `npm run typecheck`, `npm run test:e2e`. Um teste só: `npx vitest run test/arquivo.test.ts -t "nome"` dentro de `apps/api` (ou `apps/web`).

---

### Task 0: Aplicação no Mercado Pago e credenciais de teste (o Orquestrador guia o usuário; corre em paralelo às Tasks 1–12)

Ninguém do time digita ou lê credencial. O Orquestrador manda ao usuário os passos abaixo, um bloco por vez, e confere o resultado só pelos nomes das variáveis (nunca pelos valores).

- [ ] **Step 1: Criar a aplicação (usuário, no navegador)**

1. Entrar em https://www.mercadopago.com.br/developers com a conta Mercado Pago do CPF.
2. "Suas integrações" → "Criar aplicação": nome **FinControl**; tipo de solução **Pagamentos online**; integração **sem plataforma de e-commerce**; produtos **Checkout Transparente (Bricks/Orders)** e **Assinaturas**. Aceitar os termos.
3. Na aplicação, menu **Contas de teste** → "+ Criar conta de teste", duas vezes, país **Brasil**: uma **Vendedor** ("FinControl vendedor") e uma **Comprador** ("FinControl comprador", com saldo, ex.: R$ 1.000). Guardar o usuário e a senha das duas num lugar seu (gerenciador de senhas), nunca no chat.
4. Menu **Credenciais de teste**: copiar a **Public Key** e o **Access Token** de teste (nas aplicações novas, começam com `APP_USR-`).
5. Menu **Webhooks** → "Configurar notificações" → aba **Modo teste**: URL `https://<URL fixa da prévia da API>/api/v1/billing/webhook` (o DevOps informa a URL fixa do branch `feat/pagamento-mercado-pago` no projeto da API na Vercel). Eventos: **Pagamentos**, **Planos e assinaturas** (`subscription_preapproval` e `subscription_authorized_payment`) e **Order (Mercado Pago)**. Salvar e **revelar a assinatura secreta**.

- [ ] **Step 2: Gravar os segredos sem passar pelo chat (usuário)**

O usuário abre o Bloco de Notas e salva `C:\Users\botel\OneDrive\Desktop\FinControl\.secrets\mercadopago.test.env` com:

```
MP_ACCESS_TOKEN=<Access Token de teste>
MP_WEBHOOK_SECRET=<assinatura secreta do modo teste>
MP_TEST_PAYER_EMAIL=<e-mail do comprador de teste>
VITE_MP_PUBLIC_KEY=<Public Key de teste>
```

O Orquestrador confere sem ver os valores:

```bash
cd /c/Users/botel/OneDrive/Desktop/FinControl
git check-ignore -q .secrets/mercadopago.test.env && echo "fora do git"
node --env-file=.secrets/mercadopago.test.env -e "for (const k of ['MP_ACCESS_TOKEN','MP_WEBHOOK_SECRET','MP_TEST_PAYER_EMAIL','VITE_MP_PUBLIC_KEY']) console.log(k, process.env[k] ? 'ok' : 'FALTA')"
```

Expected: `fora do git` e as quatro com `ok`.

- [ ] **Step 3: Vercel, só nas prévias (o usuário roda com `!`, porque o classificador bloqueia o agente)**

```bash
cd /c/Users/botel/OneDrive/Desktop/FinControl
for k in MP_ACCESS_TOKEN MP_WEBHOOK_SECRET MP_TEST_PAYER_EMAIL; do node --env-file=.secrets/mercadopago.test.env -e "process.stdout.write(process.env.$k)" | npx vercel env add $k preview --cwd apps/api; done
node --env-file=.secrets/mercadopago.test.env -e "process.stdout.write(process.env.VITE_MP_PUBLIC_KEY)" | npx vercel env add VITE_MP_PUBLIC_KEY preview --cwd apps/web
```

**Nunca** em `production` (M10). Para o desenvolvimento local, o usuário copia as três primeiras linhas para `apps/api/.env` e a quarta para `apps/web/.env.local` (os dois fora do git).

- [ ] **Step 4: Registrar no HANDOFF (sem valores)**

Anotar em `docs/HANDOFF.md` (Task 12) onde ficam os segredos, quais ambientes da Vercel têm cada variável e que a produção não tem nenhuma.

---

### Task 1: Configuração, schema e migration

**Files:**
- Modify: `apps/api/src/config/env.ts`, `apps/api/src/config/env.test.ts`, `apps/api/.env.example`, `apps/api/prisma/schema.prisma`, `apps/api/test/helpers/db.ts`
- Create: `apps/api/prisma/migrations/20261203120000_pagamento_mercado_pago/migration.sql`

**Interfaces:**
- Produces: `config.MP_ACCESS_TOKEN?: string`, `config.MP_WEBHOOK_SECRET?: string`, `config.MP_TEST_PAYER_EMAIL?: string`; Prisma: `SubscriptionStatus.incomplete`, enum `PaymentMethod { card pix }`, `Subscription.pendingPlan`, `pendingCycle`, `paymentMethod`, `cardLast4`, `canceledAt`; modelo `db.billingEvent` (`id`, `type`, `resourceId`, `receivedAt`, `processedAt`).

- [ ] **Step 1: Teste das variáveis novas**

Em `apps/api/src/config/env.test.ts`, dentro do `describe('loadConfig')`:

```ts
  it('Mercado Pago (sub-projeto 25): opcional, token e segredo juntos', () => {
    const base = { ...process.env, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined, MP_TEST_PAYER_EMAIL: undefined };
    expect(loadConfig(base).MP_ACCESS_TOKEN).toBeUndefined();
    const ok = loadConfig({ ...base, MP_ACCESS_TOKEN: 'APP_USR-123-abc', MP_WEBHOOK_SECRET: 'segredo-de-teste-123', MP_TEST_PAYER_EMAIL: 'test_user_1@testuser.com' });
    expect(ok.MP_ACCESS_TOKEN).toBe('APP_USR-123-abc');
    expect(ok.MP_TEST_PAYER_EMAIL).toBe('test_user_1@testuser.com');
    expect(() => loadConfig({ ...base, MP_ACCESS_TOKEN: 'APP_USR-123-abc' })).toThrow(/MP_ACCESS_TOKEN/);
    expect(() => loadConfig({ ...base, MP_ACCESS_TOKEN: 'chave-qualquer', MP_WEBHOOK_SECRET: 'segredo-de-teste-123' })).toThrow(/MP_ACCESS_TOKEN/);
  });
```

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run src/config/env.test.ts -t "Mercado Pago"` — Expected: FAIL (`MP_ACCESS_TOKEN` não é validado).

- [ ] **Step 3: Implementar**

Em `apps/api/src/config/env.ts`, logo depois de `COURTESY_EMAILS`:

```ts
  // Sub-projeto 25: Mercado Pago. Sem o token, as rotas de pagamento respondem 503. Credenciais de TESTE no
  // desenvolvimento e nas prévias; as de produção só no lançamento (M10).
  MP_ACCESS_TOKEN: z.string().regex(/^(APP_USR|TEST)-[\w-]+$/, 'Access token do Mercado Pago inválido').optional(),
  // Assinatura secreta dos avisos (Suas integrações → Webhooks); confere o x-signature.
  MP_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Só no sandbox: o e-mail do comprador de teste (o Mercado Pago não aceita pagador real com vendedor de teste).
  MP_TEST_PAYER_EMAIL: z.email().optional(),
```

Troque o `.refine(...)` do fim por dois encadeados:

```ts
}).refine(
  (e) => [e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].every((v) => v === undefined) || [e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].every((v) => v !== undefined),
  { message: 'Informe VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT juntas', path: ['VAPID_PUBLIC_KEY'] },
).refine((e) => (e.MP_ACCESS_TOKEN === undefined) === (e.MP_WEBHOOK_SECRET === undefined), {
  message: 'Informe MP_ACCESS_TOKEN e MP_WEBHOOK_SECRET juntas',
  path: ['MP_ACCESS_TOKEN'],
});
```

Em `apps/api/.env.example`, no fim (comentadas: vazias, elas não passariam na validação):

```
# Sub-projeto 25: Mercado Pago, credenciais de TESTE (nunca as de produção aqui). Os valores ficam em
# .secrets/mercadopago.test.env; copie para o seu .env local e tire o "#".
# MP_ACCESS_TOKEN=
# MP_WEBHOOK_SECRET=
# MP_TEST_PAYER_EMAIL=
```

Run: `npx vitest run src/config/env.test.ts` — Expected: PASS.

- [ ] **Step 4: Schema do Prisma**

Em `apps/api/prisma/schema.prisma`, no `enum SubscriptionStatus`, acrescente `incomplete` como primeiro valor e o comentário:

```prisma
/// Sub-projeto 24: estado da assinatura. O plano efetivo sai de `effectivePlan` (src/domain/plans.ts).
/// `incomplete` (sub-projeto 25, M5): conta nova esperando o cartão ou o Pix.
enum SubscriptionStatus {
  incomplete
  trial
  active
  expired
  courtesy
}
```

Depois do `enum BillingCycle`:

```prisma
/// Sub-projeto 25: como a assinatura é paga.
enum PaymentMethod {
  card
  pix
}
```

No `model Subscription`, depois de `providerRef`:

```prisma
  /// Sub-projeto 25 (M7): o que muda na próxima renovação (downgrade, troca de ciclo).
  pendingPlan      PaidPlan?          @map("pending_plan")
  pendingCycle     BillingCycle?      @map("pending_cycle")
  paymentMethod    PaymentMethod?     @map("payment_method")
  /// Só os 4 últimos dígitos, para o Perfil (M11). Nenhum outro dado do cartão.
  cardLast4        String?            @map("card_last4")
  /// Assinatura do cartão cancelada (pela pessoa ou pelo Mercado Pago): o acesso segue até o fim do período (M6, M8).
  canceledAt       DateTime?          @map("canceled_at") @db.Timestamptz
```

e acrescente `@@index([providerRef])` junto do `@@index` que já existe.

No fim do arquivo:

```prisma
/// Avisos do Mercado Pago (sub-projeto 25, M9): um por evento, para processar uma vez só. Sem dados do cartão nem do
/// pagador. `pix-applied:<order>` também mora aqui: cada order paga soma 12 meses uma vez só.
model BillingEvent {
  id          String    @id
  type        String
  resourceId  String    @map("resource_id")
  receivedAt  DateTime  @default(now()) @map("received_at") @db.Timestamptz
  processedAt DateTime? @map("processed_at") @db.Timestamptz

  @@map("billing_events")
}
```

- [ ] **Step 5: Migration**

Run (em `apps/api`, banco local de pé): `npx prisma migrate dev --create-only --name pagamento_mercado_pago` e renomeie a pasta para `20261203120000_pagamento_mercado_pago`. Conteúdo de `migration.sql`:

```sql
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
```

Em `apps/api/test/helpers/db.ts`, acrescente `"billing_events"` ao `TRUNCATE`:

```ts
    'TRUNCATE "transactions", "loans", "bank_rates", "budgets", "goal_contributions", "goals", "recurrence_skips", "recurrences", "categories", "accounts", "profiles", "deleted_users", "trial_history", "billing_events" CASCADE',
```

- [ ] **Step 6: Aplicar no banco local e rodar a suíte inteira**

Run (em `apps/api`): `npx prisma migrate dev` e depois `npm test -w @fincontrol/api` na raiz.
Expected: tudo passa sem mudar nenhum teste existente. Se o `typecheck` reclamar do `switch` de `accessEndsAt`, que ainda não conhece `incomplete`, faça a Task 2 (que trata o caso) antes de commitar as duas juntas.

- [ ] **Step 7: Testar a migration contra a estrutura de produção (critério 10)**

Mesmo roteiro do SP24 (Task 1, Step 7): um Postgres 17 descartável na porta 55432 (nunca o 5435), só com a **estrutura** de produção (`--schema-only`). A URL sai do arquivo de segredos sem aparecer na tela. Se o classificador bloquear o `pg_dump`, o Orquestrador pede ao usuário que rode as linhas do `pg_dump` com `! `.

```bash
TMP="<scratchpad da sessão>"
docker run -d --rm --name sp25-mig -e POSTGRES_PASSWORD=sp25 -p 55432:5432 postgres:17
PROD_URL="$(node --env-file=.secrets/api.production.env -e 'process.stdout.write(process.env.DIRECT_URL ?? process.env.DATABASE_URL)')"
docker run --rm --network host -e PROD_URL="$PROD_URL" postgres:17 \
  sh -c 'pg_dump "$PROD_URL" --schema-only --schema=public --no-owner --no-privileges' > "$TMP/estrutura-public.sql"
unset PROD_URL
L=postgresql://postgres:sp25@localhost:55432/postgres
psql "$L" -v ON_ERROR_STOP=1 -c 'CREATE ROLE anon; CREATE ROLE authenticated;'
psql "$L" -v ON_ERROR_STOP=1 -f "$TMP/estrutura-public.sql"
psql "$L" -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO profiles (id, name, is_demo, updated_at) VALUES ('00000000-0000-0000-0000-000000000001', 'Ana', false, now());
INSERT INTO subscriptions (user_id, status, trial_ends_at, updated_at) VALUES ('00000000-0000-0000-0000-000000000001', 'trial', NULL, now());
SQL
psql "$L" -v ON_ERROR_STOP=1 -f apps/api/prisma/migrations/20261203120000_pagamento_mercado_pago/migration.sql
psql "$L" -t -A -c "SELECT enum_range(NULL::\"SubscriptionStatus\")"
psql "$L" -t -A -c "SELECT status, payment_method IS NULL, card_last4 IS NULL FROM subscriptions"
psql "$L" -v ON_ERROR_STOP=1 -c "UPDATE subscriptions SET status = 'incomplete', card_last4 = '4242'"
psql "$L" -c "UPDATE subscriptions SET card_last4 = '4242424242424242'" ; echo "esperado acima: violação de subscriptions_card_last4_check"
docker stop sp25-mig
```

Expected: `{incomplete,trial,active,expired,courtesy}`; a linha antiga continua `trial|t|t`; o `UPDATE` para `incomplete` funciona; o cartão inteiro é recusado pela checagem. Se a `profiles` de produção tiver outra coluna obrigatória sem padrão, inclua-a no `INSERT` fictício. Anote o resultado no relatório da tarefa.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/config apps/api/.env.example apps/api/prisma apps/api/test/helpers/db.ts
git commit -m "feat(api): estado aguardando pagamento, colunas da cobrança e tabela de avisos do Mercado Pago (sub-projeto 25)"
```

---

### Task 2: Tipos compartilhados, preços e o `incomplete` no plano efetivo

**Files:**
- Modify: `packages/shared/src/schemas/subscription.ts`, `apps/api/src/domain/plans.ts`, `apps/api/src/domain/plans.test.ts`, `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/web/src/features/subscription/app-plans.ts`, `apps/web/src/test/fakes.ts`
- Create: `packages/shared/src/schemas/subscription.test.ts`

**Interfaces:**
- Produces (shared): `SubscriptionStatus` com `'incomplete'`; `PaymentMethod = 'card' | 'pix'`; `PLAN_PRICES_CENTS: Record<PaidPlan, Record<BillingCycle, number>>`; `CYCLE_MONTHS: Record<BillingCycle, 1 | 12>`; `planFromPrice(cents: number | null, months: number | null): { plan: PaidPlan; cycle: BillingCycle } | null`; `BillingDTO`; `SubscriptionDTO.billing: BillingDTO | null`; `PixChargeDTO`; `subscribeSchema`, `pixSchema`, `changePlanSchema`, `cardSchema` e os tipos `SubscribeInput`, `PixInput`, `ChangePlanInput`, `CardInput`.
- Produces (API): `SubscriptionState` com `createdAt?`, `providerRef?`, `paymentMethod?`, `cardLast4?`, `pendingPlan?`, `pendingCycle?`, `canceledAt?`; `addMonthsUtc(d: Date, months: number): Date`; `PIX_RENEWAL_NOTICE_DAYS = 7`; `BILLING_GRACE_DAYS = 3`; `cardGraceApplies(sub): boolean` (a Task 4 usa o mesmo critério no SQL da rotina diária).

- [ ] **Step 1: Testes do shared**

`packages/shared/src/schemas/subscription.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { cardSchema, changePlanSchema, PLAN_PRICES_CENTS, planFromPrice, pixSchema, subscribeSchema } from './subscription';

describe('preços e planos (sub-projeto 25)', () => {
  it('os quatro preços do P1, em centavos', () => {
    expect(PLAN_PRICES_CENTS).toEqual({ essential: { monthly: 1099, yearly: 10990 }, pro: { monthly: 1999, yearly: 19990 } });
  });

  it('acha o plano pelo valor e pela frequência da assinatura do Mercado Pago', () => {
    expect(planFromPrice(1999, 1)).toEqual({ plan: 'pro', cycle: 'monthly' });
    expect(planFromPrice(10990, 12)).toEqual({ plan: 'essential', cycle: 'yearly' });
    expect(planFromPrice(1999, 12)).toBeNull();
    expect(planFromPrice(null, 1)).toBeNull();
  });

  it('valida o corpo das rotas', () => {
    expect(subscribeSchema.parse({ plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242' })).toEqual({
      plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242',
    });
    expect(subscribeSchema.safeParse({ plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242424242424242' }).success).toBe(false);
    expect(subscribeSchema.safeParse({ plan: 'gratis', cycle: 'monthly', cardToken: 'tok_1' }).success).toBe(false);
    expect(pixSchema.safeParse({ plan: 'essential' }).success).toBe(true);
    expect(changePlanSchema.safeParse({ plan: 'pro', cycle: 'yearly' }).success).toBe(true);
    expect(cardSchema.safeParse({ cardToken: '' }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Ver falhar**

Run (em `packages/shared`): `npx vitest run src/schemas/subscription.test.ts` — Expected: FAIL (os exports não existem).

- [ ] **Step 3: Implementar no shared**

`packages/shared/src/schemas/subscription.ts` inteiro:

```ts
import { z } from 'zod';

/** Sub-projetos 24 e 25: assinatura e plano efetivo. `incomplete` = conta nova esperando o cartão ou o Pix (M5). */
export type SubscriptionStatus = 'incomplete' | 'trial' | 'active' | 'expired' | 'courtesy';
export type PaidPlan = 'essential' | 'pro';
/** O que a conta usa agora: o plano, ou `blocked` (sem plano, P4). */
export type EffectivePlan = PaidPlan | 'blocked';
export type BillingCycle = 'monthly' | 'yearly';
export type PaymentMethod = 'card' | 'pix';

/** P1: preços em centavos. Fonte única para a web e a API. */
export const PLAN_PRICES_CENTS: Record<PaidPlan, Record<BillingCycle, number>> = {
  essential: { monthly: 1099, yearly: 10990 },
  pro: { monthly: 1999, yearly: 19990 },
};

export const CYCLE_MONTHS: Record<BillingCycle, 1 | 12> = { monthly: 1, yearly: 12 };

/** O plano e o ciclo de uma assinatura do Mercado Pago, pelo valor e pela frequência dela. Nulo se não bate com nenhum. */
export function planFromPrice(cents: number | null, months: number | null): { plan: PaidPlan; cycle: BillingCycle } | null {
  for (const plan of ['essential', 'pro'] as const) {
    for (const cycle of ['monthly', 'yearly'] as const) {
      if (PLAN_PRICES_CENTS[plan][cycle] === cents && CYCLE_MONTHS[cycle] === months) return { plan, cycle };
    }
  }
  return null;
}

/** Prévia do upgrade (P7): só contagens, nunca o conteúdo. */
export type ProDataCountsDTO = { assets: number; debts: number; loans: number; transactions: number };

/** Sub-projeto 25: a cobrança, para o Perfil e a tela de planos. */
export type BillingDTO = {
  /** O Mercado Pago está configurado na API (sem ele, a web mostra "pagamento indisponível"). */
  available: boolean;
  paymentMethod: PaymentMethod | null;
  /** O plano pago escolhido (no teste, o que será cobrado no 8º dia). */
  paidPlan: PaidPlan | null;
  /** Fim do período pago (ISO): próxima cobrança no cartão, vencimento no Pix. */
  currentPeriodEnd: string | null;
  cardLast4: string | null;
  pendingPlan: PaidPlan | null;
  pendingCycle: BillingCycle | null;
  /** Assinatura do cartão cancelada (ISO): o acesso segue até o fim do período. */
  canceledAt: string | null;
  /** Pix anual a 7 dias (ou menos) do fim: faixa para pagar o próximo ano (M4). */
  pixRenewalDue: boolean;
};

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
  /** Nulo na demo (P10). */
  billing: BillingDTO | null;
};

/** QR code do Pix anual (M4). */
export type PixChargeDTO = { orderId: string; qrCode: string; qrCodeBase64: string; expiresAt: string };

const plan = z.enum(['essential', 'pro']);
const cycle = z.enum(['monthly', 'yearly']);
/** O `card_token` do Brick: uso único, nunca guardado. */
const cardToken = z.string().trim().min(1).max(200);
const cardLast4 = z.string().regex(/^\d{4}$/).optional();

export const subscribeSchema = z.object({ plan, cycle, cardToken, cardLast4 });
export const pixSchema = z.object({ plan });
export const changePlanSchema = z.object({ plan, cycle });
export const cardSchema = z.object({ cardToken, cardLast4 });

export type SubscribeInput = z.infer<typeof subscribeSchema>;
export type PixInput = z.infer<typeof pixSchema>;
export type ChangePlanInput = z.infer<typeof changePlanSchema>;
export type CardInput = z.infer<typeof cardSchema>;

/** `code` dos 402 da API. */
export const PLAN_REQUIRED = 'plan_required';
export const SUBSCRIPTION_EXPIRED = 'subscription_expired';
```

Run: `npx vitest run src/schemas/subscription.test.ts` — Expected: PASS.

- [ ] **Step 4: Testes do `incomplete` e dos meses**

Em `apps/api/src/domain/plans.test.ts`, inclua `addMonthsUtc` no import e acrescente:

```ts
describe('incomplete e meses (sub-projeto 25)', () => {
  it('incomplete é bloqueado e apagado 30 dias depois da criação (M5)', () => {
    const inc = sub({ status: 'incomplete', createdAt: at(-2 * DAY_MS) });
    expect(effectivePlan(inc, NOW, true)).toBe('blocked');
    expect(effectivePlan(inc, NOW, false)).toBe('pro');
    expect(deleteAtOf(inc, NOW, true)).toEqual(at(28 * DAY_MS));
  });

  it('soma meses no calendário, sem passar do último dia do mês', () => {
    expect(addMonthsUtc(new Date('2026-01-31T12:00:00Z'), 1)).toEqual(new Date('2026-02-28T12:00:00Z'));
    expect(addMonthsUtc(new Date('2026-12-02T15:00:00Z'), 12)).toEqual(new Date('2027-12-02T15:00:00Z'));
    expect(addMonthsUtc(new Date('2028-02-29T00:00:00Z'), 12)).toEqual(new Date('2029-02-28T00:00:00Z'));
  });
});

describe('tolerância de cobrança de 3 dias (decisão do usuário, 2026-12-02)', () => {
  const card = { paymentMethod: 'card' as const, providerRef: 'pre_1', canceledAt: null };
  const HOUR = 60 * 60 * 1000;

  it('cartão em vigor: acesso até 2 dias e 23 h depois do fim; bloqueado aos 3 dias', () => {
    const active = (end: Date) => sub({ status: 'active', plan: 'pro', currentPeriodEnd: end, ...card });
    expect(effectivePlan(active(at(-(2 * DAY_MS + 23 * HOUR))), NOW, true)).toBe('pro');
    expect(effectivePlan(active(at(-3 * DAY_MS)), NOW, true)).toBe('blocked');
    const trial = (end: Date) => sub({ status: 'trial', trialEndsAt: end, ...card });
    expect(effectivePlan(trial(at(-(2 * DAY_MS + 23 * HOUR))), NOW, true)).toBe('pro');
    expect(effectivePlan(trial(at(-3 * DAY_MS)), NOW, true)).toBe('blocked');
  });

  it('cancelada e Pix bloqueiam no fim do período, como antes', () => {
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: NOW, ...card, canceledAt: at(-DAY_MS) }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: NOW, paymentMethod: 'pix', providerRef: 'ORD1' }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ status: 'trial', trialEndsAt: NOW }), NOW, true)).toBe('blocked');
  });

  it('a carência de 30 dias para apagar conta a partir do fim da tolerância', () => {
    const s = sub({ status: 'active', plan: 'pro', currentPeriodEnd: at(-4 * DAY_MS), ...card });
    expect(deleteAtOf(s, NOW, true)).toEqual(at(-4 * DAY_MS + 3 * DAY_MS + 30 * DAY_MS));
  });
});
```

Run: `npx vitest run src/domain/plans.test.ts` — Expected: FAIL (`addMonthsUtc` não existe; `incomplete` não tem caso no `switch`; sem tolerância).

- [ ] **Step 5: Implementar no domínio**

Em `apps/api/src/domain/plans.ts`, troque o import e o tipo:

```ts
import type { BillingCycle, EffectivePlan, PaidPlan, PaymentMethod, SubscriptionStatus } from '@fincontrol/shared';
```

```ts
export type SubscriptionState = {
  status: SubscriptionStatus;
  plan: PaidPlan | null;
  billingCycle?: BillingCycle | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  expiredAt: Date | null;
  /** Sub-projeto 25: a conta `incomplete` conta os 30 dias a partir daqui. */
  createdAt?: Date;
  providerRef?: string | null;
  paymentMethod?: PaymentMethod | null;
  cardLast4?: string | null;
  pendingPlan?: PaidPlan | null;
  pendingCycle?: BillingCycle | null;
  canceledAt?: Date | null;
};
```

Troque o `accessEndsAt` inteiro (tolerância de cobrança, decisão do usuário de 2026-12-02):

```ts
/**
 * Tolerância de cobrança (sub-projeto 25, decisão do usuário): o Mercado Pago cobra "no dia" e o aviso chega depois, e
 * tenta de novo quando a cobrança é recusada (M6). A assinatura do cartão em vigor só bloqueia 3 dias depois do fim.
 */
export const BILLING_GRACE_DAYS = 3;

/** Assinatura do cartão em vigor: `trial`/`active`, com a assinatura do Mercado Pago e não cancelada. */
export const cardGraceApplies = (sub: SubscriptionState): boolean =>
  (sub.status === 'trial' || sub.status === 'active') && sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt;

/**
 * Até quando a conta tem acesso (ou desde quando não tem, no `expired`/`incomplete`). Nulo = sem fim. Com a
 * tolerância de cobrança, o fim do teste ou do período vale 3 dias depois; a carência de 30 dias conta daí.
 */
export function accessEndsAt(sub: SubscriptionState): Date | null {
  const grace = (end: Date | null) => (end && cardGraceApplies(sub) ? new Date(end.getTime() + BILLING_GRACE_DAYS * DAY_MS) : end);
  switch (sub.status) {
    case 'incomplete':
      return sub.createdAt ?? null;
    case 'trial':
      return grace(sub.trialEndsAt);
    case 'active':
      return grace(sub.currentPeriodEnd);
    case 'expired':
      return sub.expiredAt;
    case 'courtesy':
      return null;
  }
}
```

No `effectivePlan`, troque a linha do `expired`:

```ts
  if (sub.status === 'expired' || sub.status === 'incomplete') return 'blocked';
```

No fim do arquivo:

```ts
/** Sub-projeto 25 (M4): a faixa do Pix anual aparece a 7 dias do fim. */
export const PIX_RENEWAL_NOTICE_DAYS = 7;

/** Soma meses no calendário (UTC), parando no último dia do mês: 31/01 + 1 mês = 28/02. */
export function addMonthsUtc(d: Date, months: number): Date {
  const r = new Date(d.getTime());
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + months);
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}
```

Run: `npx vitest run src/domain/plans.test.ts` — Expected: PASS.

- [ ] **Step 6: Web, fakes e resumo usam os tipos novos**

Em `apps/web/src/features/subscription/app-plans.ts`, importe os preços do shared e troque os números:

```ts
import { PLAN_PRICES_CENTS, type PaidPlan } from '@fincontrol/shared';
```

```ts
    monthlyCents: PLAN_PRICES_CENTS.essential.monthly,
    yearlyCents: PLAN_PRICES_CENTS.essential.yearly,
```

```ts
    monthlyCents: PLAN_PRICES_CENTS.pro.monthly,
    yearlyCents: PLAN_PRICES_CENTS.pro.yearly,
```

Em `apps/web/src/test/fakes.ts`, acrescente `billing: null,` ao `PRO_SUBSCRIPTION` (depois de `proData: null,`).

Em `apps/api/src/modules/subscriptions/subscriptions.service.ts`, no objeto devolvido por `summary`, acrescente por ora `billing: null,` (a Task 9 preenche).

- [ ] **Step 7: Suítes e tipos**

Run (raiz): `npm run typecheck`, `npm test -w @fincontrol/shared`, `npm test -w @fincontrol/api` e `npm test -w @fincontrol/web` — Expected: tudo passa. Os testes que comparam o `SubscriptionDTO` inteiro com `toEqual` ganham `billing: null`; ajuste só esses.

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/schemas apps/api/src apps/api/test apps/web/src
git commit -m "feat(shared): preços numa fonte só, tipos da cobrança e o estado aguardando pagamento no plano efetivo (sub-projeto 25)"
```

---

### Task 3: Cliente do Mercado Pago e conferência do `x-signature`

**Files:**
- Create: `apps/api/src/infra/mercadopago-client.ts`, `apps/api/src/infra/mercadopago-client.test.ts`, `apps/api/src/infra/mercadopago-signature.ts`, `apps/api/src/infra/mercadopago-signature.test.ts`
- Modify: `apps/api/test/helpers/fakes.ts`

**Interfaces:**
- Consumes: `PLAN_PRICES_CENTS`, `CYCLE_MONTHS` (Task 2).
- Produces: `MercadoPagoError` (`status: number`, `code: string | null`, getter `refused: boolean` = 4xx); os tipos `MpPreapproval { id; status; externalReference: string | null; nextPaymentDate: Date | null; amountCents: number | null; frequencyMonths: number | null }`, `MpAuthorizedPayment { id; preapprovalId: string | null; status: string; paymentStatus: string | null }` e `MpOrder { id; status: string; statusDetail: string | null; externalReference: string | null; totalCents: number | null; qrCode: string | null; qrCodeBase64: string | null }`; `interface MercadoPagoClient` com `createPreapproval(input: CreatePreapprovalInput)`, `getPreapproval(id)`, `updatePreapproval(id, patch: PreapprovalPatch)`, `getAuthorizedPayment(id)`, `createPixOrder(input: CreatePixOrderInput)` e `getOrder(id)`; `createMercadoPagoClient(opts: { accessToken: string; fetchFn?: typeof fetch })`; `isCanceledStatus(status: string): boolean`; `verifyMercadoPagoSignature(input): boolean`; nos testes, `fakeMercadoPago()`, `signWebhook()` e `WEBHOOK_SECRET`.

- [ ] **Step 1: Testes da assinatura dos avisos**

`apps/api/src/infra/mercadopago-signature.test.ts`:

```ts
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyMercadoPagoSignature } from './mercadopago-signature';

const SECRET = 'segredo-de-teste-123';
const NOW = new Date('2026-12-02T15:00:00Z');
const ts = String(Math.floor(NOW.getTime() / 1000));
const sign = (manifest: string) => createHmac('sha256', SECRET).update(manifest).digest('hex');

describe('x-signature do Mercado Pago (sub-projeto 25, M9)', () => {
  it('aceita o manifesto oficial id;request-id;ts', () => {
    const v1 = sign(`id:123456;request-id:req-1;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: '123456', secret: SECRET, now: NOW })).toBe(true);
  });

  it('id com letras entra em minúsculas (orders: ORD01...)', () => {
    const v1 = sign(`id:ord01abc;request-id:req-1;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts}, v1=${v1}`, xRequestId: 'req-1', dataId: 'ORD01ABC', secret: SECRET, now: NOW })).toBe(true);
  });

  it('omite do manifesto o que não veio', () => {
    const v1 = sign(`id:9;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts},v1=${v1}`, xRequestId: undefined, dataId: '9', secret: SECRET, now: NOW })).toBe(true);
  });

  it('recusa segredo errado, id trocado, cabeçalho faltando ou torto', () => {
    const v1 = sign(`id:123456;request-id:req-1;ts:${ts};`);
    const base = { xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: '123456', secret: SECRET, now: NOW };
    expect(verifyMercadoPagoSignature({ ...base, secret: 'outro-segredo-qualquer' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, dataId: '999' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: undefined })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: 'lixo' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: `ts=${ts},v1=zz` })).toBe(false);
  });

  it('recusa aviso com mais de 5 minutos (repetição de um aviso antigo)', () => {
    const old = String(Number(ts) - 301);
    const v1 = sign(`id:1;request-id:r;ts:${old};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${old},v1=${v1}`, xRequestId: 'r', dataId: '1', secret: SECRET, now: NOW })).toBe(false);
  });

  it('aceita o ts em milissegundos (formato antigo da documentação)', () => {
    const ms = String(NOW.getTime());
    const v1 = sign(`id:1;request-id:r;ts:${ms};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ms},v1=${v1}`, xRequestId: 'r', dataId: '1', secret: SECRET, now: NOW })).toBe(true);
  });
});
```

- [ ] **Step 2: Implementar a conferência**

Run antes: `npx vitest run src/infra/mercadopago-signature.test.ts` — Expected: FAIL (módulo não existe).

`apps/api/src/infra/mercadopago-signature.ts`:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Confere o `x-signature` dos avisos do Mercado Pago (sub-projeto 25, M9), como o `WebhookSignatureValidator` do SDK
 * oficial: manifesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (cada par omitido se não veio; `data.id` em
 * minúsculas), HMAC-SHA256 com a assinatura secreta, comparação em tempo constante e tolerância de 300 s no `ts`.
 */
export function verifyMercadoPagoSignature(input: {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  dataId: string | undefined;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
}): boolean {
  if (!input.xSignature) return false;
  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of input.xSignature.split(',')) {
    const [key, ...rest] = part.split('=');
    const value = rest.join('=').trim();
    if (key?.trim() === 'ts') ts = value;
    else if (key?.trim() === 'v1') v1 = value;
  }
  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  // A documentação atual fala em segundos; uma versão antiga, em milissegundos. Os dois são aceitos.
  const tsSeconds = ts.length > 12 ? Number(ts) / 1000 : Number(ts);
  if (Math.abs(input.now.getTime() / 1000 - tsSeconds) > (input.toleranceSeconds ?? 300)) return false;
  let manifest = '';
  if (input.dataId) manifest += `id:${input.dataId.toLowerCase()};`;
  if (input.xRequestId) manifest += `request-id:${input.xRequestId};`;
  manifest += `ts:${ts};`;
  const expected = createHmac('sha256', input.secret).update(manifest).digest();
  const received = Buffer.from(v1, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

Run: `npx vitest run src/infra/mercadopago-signature.test.ts` — Expected: PASS.

- [ ] **Step 3: Testes do cliente HTTP**

`apps/api/src/infra/mercadopago-client.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { createMercadoPagoClient, isCanceledStatus, MercadoPagoError } from './mercadopago-client';

type Call = { url: string; init: RequestInit };
function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const json = (c: Call) => JSON.parse(String(c.init.body)) as Record<string, unknown>;

describe('cliente do Mercado Pago (sub-projeto 25)', () => {
  it('cria a assinatura autorizada com start_date, valor em reais e external_reference', async () => {
    const f = fakeFetch(201, {
      id: 'pre_1', status: 'authorized', external_reference: 'u1', next_payment_date: '2026-12-09T15:00:00.000-03:00',
      auto_recurring: { transaction_amount: 19.99, frequency: 1, frequency_type: 'months' },
    });
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn });
    const pre = await mp.createPreapproval({
      userId: 'u1', plan: 'pro', cycle: 'monthly', cardTokenId: 'tok', payerEmail: 'a@b.com', startDate: new Date('2026-12-09T18:00:00Z'), backUrl: 'https://app/perfil',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/preapproval');
    expect(f.calls[0]!.init.method).toBe('POST');
    expect((f.calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer APP_USR-x');
    expect(json(f.calls[0]!)).toEqual({
      reason: 'FinControl Pro mensal', external_reference: 'u1', payer_email: 'a@b.com', card_token_id: 'tok', back_url: 'https://app/perfil', status: 'authorized',
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: 19.99, currency_id: 'BRL', start_date: '2026-12-09T18:00:00.000Z' },
    });
    expect(pre).toEqual({ id: 'pre_1', status: 'authorized', externalReference: 'u1', nextPaymentDate: new Date('2026-12-09T18:00:00.000Z'), amountCents: 1999, frequencyMonths: 1 });
  });

  it('sem teste (volta de quem já usou), não manda start_date', async () => {
    const f = fakeFetch(201, { id: 'pre_2', status: 'authorized', auto_recurring: {} });
    await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPreapproval({
      userId: 'u1', plan: 'essential', cycle: 'yearly', cardTokenId: 't', payerEmail: 'a@b.com', startDate: null, backUrl: 'https://app/perfil',
    });
    const auto = json(f.calls[0]!).auto_recurring as Record<string, unknown>;
    expect(auto.start_date).toBeUndefined();
    expect(auto.frequency).toBe(12);
    expect(auto.transaction_amount).toBe(109.9);
  });

  it('PUT com cancelamento, cartão novo, valor e frequência', async () => {
    const f = fakeFetch(200, { id: 'pre_1', status: 'cancelled', auto_recurring: {} });
    const mp = createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn });
    await mp.updatePreapproval('pre_1', { status: 'cancelled' });
    await mp.updatePreapproval('pre_1', { cardTokenId: 'tok2' });
    await mp.updatePreapproval('pre_1', { amountCents: 19990, frequencyMonths: 12 });
    expect(f.calls.map((c) => [c.url, c.init.method])).toEqual([
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
      ['https://api.mercadopago.com/preapproval/pre_1', 'PUT'],
    ]);
    expect(json(f.calls[0]!)).toEqual({ status: 'cancelled' });
    expect(json(f.calls[1]!)).toEqual({ card_token_id: 'tok2' });
    expect(json(f.calls[2]!)).toEqual({ auto_recurring: { transaction_amount: 199.9, currency_id: 'BRL', frequency: 12, frequency_type: 'months' } });
  });

  it('order do Pix com idempotência, valor em texto e o QR code', async () => {
    const f = fakeFetch(201, {
      id: 'ORD01ABC', status: 'action_required', status_detail: 'waiting_transfer', external_reference: 'pix:u1:pro', total_amount: '199.90',
      transactions: { payments: [{ payment_method: { id: 'pix', qr_code: '000201...', qr_code_base64: 'iVBOR' } }] },
    });
    const order = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).createPixOrder({
      userId: 'u1', plan: 'pro', payerEmail: 'a@b.com', payerFirstName: 'APRO', idempotencyKey: 'k-1',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/v1/orders');
    expect((f.calls[0]!.init.headers as Record<string, string>)['X-Idempotency-Key']).toBe('k-1');
    expect(json(f.calls[0]!)).toEqual({
      type: 'online', processing_mode: 'automatic', total_amount: '199.90', external_reference: 'pix:u1:pro',
      payer: { email: 'a@b.com', first_name: 'APRO' },
      transactions: { payments: [{ amount: '199.90', payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
    });
    expect(order).toEqual({ id: 'ORD01ABC', status: 'action_required', statusDetail: 'waiting_transfer', externalReference: 'pix:u1:pro', totalCents: 19990, qrCode: '000201...', qrCodeBase64: 'iVBOR' });
  });

  it('lê a cobrança da assinatura', async () => {
    const f = fakeFetch(200, { id: 77, preapproval_id: 'pre_1', status: 'processed', payment: { id: 555, status: 'approved' } });
    expect(await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getAuthorizedPayment('77')).toEqual({
      id: '77', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved',
    });
    expect(f.calls[0]!.url).toBe('https://api.mercadopago.com/authorized_payments/77');
  });

  it('erro vira MercadoPagoError com o status e o código, sem o corpo', async () => {
    const f = fakeFetch(400, { message: 'Card token invalid', status: 400, cause: [{ code: '3034', description: 'x' }] });
    const err = await createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getPreapproval('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MercadoPagoError);
    expect(err).toMatchObject({ status: 400, code: '3034', refused: true });
    expect((err as Error).message).not.toContain('Card token');
  });

  it('ids com caracteres estranhos não viram caminho na URL', async () => {
    const f = fakeFetch(200, {});
    await expect(createMercadoPagoClient({ accessToken: 'APP_USR-x', fetchFn: f.fn }).getOrder('../v1/payments')).rejects.toThrow(/id inválido/);
    expect(f.calls).toHaveLength(0);
  });

  it('as duas grafias do cancelamento', () => {
    expect(isCanceledStatus('cancelled')).toBe(true);
    expect(isCanceledStatus('canceled')).toBe(true);
    expect(isCanceledStatus('authorized')).toBe(false);
  });
});
```

- [ ] **Step 4: Ver falhar**

Run (em `apps/api`): `npx vitest run src/infra/mercadopago-client.test.ts` — Expected: FAIL (módulo não existe).

- [ ] **Step 5: Implementar o cliente**

`apps/api/src/infra/mercadopago-client.ts`:

```ts
import { CYCLE_MONTHS, PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '@fincontrol/shared';

const BASE = 'https://api.mercadopago.com';
const PLAN_NAME: Record<PaidPlan, string> = { essential: 'Essencial', pro: 'Pro' };
const CYCLE_NAME: Record<BillingCycle, string> = { monthly: 'mensal', yearly: 'anual' };

/** Erro do Mercado Pago: só o status e o código, nunca o corpo (ele pode ecoar dados do pagador). */
export class MercadoPagoError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Mercado Pago respondeu ${status}${code ? ` (${code})` : ''}`);
    this.name = 'MercadoPagoError';
  }

  /** 4xx: o Mercado Pago recusou (cartão, dados); 5xx e rede: indisponível. */
  get refused(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

export type MpPreapproval = {
  id: string;
  status: string;
  externalReference: string | null;
  nextPaymentDate: Date | null;
  amountCents: number | null;
  frequencyMonths: number | null;
};
export type MpAuthorizedPayment = { id: string; preapprovalId: string | null; status: string; paymentStatus: string | null };
export type MpOrder = {
  id: string;
  status: string;
  statusDetail: string | null;
  externalReference: string | null;
  totalCents: number | null;
  qrCode: string | null;
  qrCodeBase64: string | null;
};

export type CreatePreapprovalInput = {
  userId: string;
  plan: PaidPlan;
  cycle: BillingCycle;
  cardTokenId: string;
  payerEmail: string;
  /** Primeira cobrança: o fim do teste (M5). Nulo = cobra na hora. */
  startDate: Date | null;
  backUrl: string;
};
export type PreapprovalPatch = { status?: 'cancelled'; cardTokenId?: string; amountCents?: number; frequencyMonths?: 1 | 12 };
export type CreatePixOrderInput = { userId: string; plan: PaidPlan; payerEmail: string; payerFirstName?: string; idempotencyKey: string };

export interface MercadoPagoClient {
  createPreapproval(input: CreatePreapprovalInput): Promise<MpPreapproval>;
  getPreapproval(id: string): Promise<MpPreapproval>;
  updatePreapproval(id: string, patch: PreapprovalPatch): Promise<MpPreapproval>;
  getAuthorizedPayment(id: string): Promise<MpAuthorizedPayment>;
  createPixOrder(input: CreatePixOrderInput): Promise<MpOrder>;
  getOrder(id: string): Promise<MpOrder>;
}

/** A documentação usa as duas grafias. */
export const isCanceledStatus = (status: string): boolean => status === 'cancelled' || status === 'canceled';

type Raw = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null);
const reais = (cents: number): number => Math.round(cents) / 100;
const reaisText = (cents: number): string => (Math.round(cents) / 100).toFixed(2);
const centsOf = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const SAFE_ID = /^[\w-]{1,64}$/;

function toPreapproval(r: Raw): MpPreapproval {
  const auto = (r.auto_recurring ?? {}) as Raw;
  const next = text(r.next_payment_date);
  return {
    id: text(r.id) ?? '',
    status: text(r.status) ?? 'unknown',
    externalReference: text(r.external_reference),
    nextPaymentDate: next ? new Date(next) : null,
    amountCents: centsOf(auto.transaction_amount),
    frequencyMonths: auto.frequency_type === 'months' && typeof auto.frequency === 'number' ? auto.frequency : null,
  };
}

function toOrder(r: Raw): MpOrder {
  const payments = ((r.transactions as Raw | undefined)?.payments ?? []) as Raw[];
  const method = (payments[0]?.payment_method ?? {}) as Raw;
  return {
    id: text(r.id) ?? '',
    status: text(r.status) ?? 'unknown',
    statusDetail: text(r.status_detail),
    externalReference: text(r.external_reference),
    totalCents: centsOf(r.total_amount),
    qrCode: text(method.qr_code),
    qrCodeBase64: text(method.qr_code_base64),
  };
}

/** Cliente do Mercado Pago (sub-projeto 25) com `fetch` injetável: os testes não usam rede. */
export function createMercadoPagoClient(opts: { accessToken: string; fetchFn?: typeof fetch }): MercadoPagoClient {
  const fetchFn = opts.fetchFn ?? fetch;

  async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Raw> {
    const res = await fetchFn(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${opts.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Bem abaixo dos 22 s que o Mercado Pago espera pela resposta do aviso.
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as Raw;
    if (!res.ok) {
      const cause = Array.isArray(data.cause) ? (data.cause[0] as Raw | undefined) : undefined;
      throw new MercadoPagoError(res.status, text(cause?.code) ?? text(data.error));
    }
    return data;
  }

  const id = (value: string): string => {
    if (!SAFE_ID.test(value)) throw new Error('id inválido do Mercado Pago');
    return value;
  };

  return {
    async createPreapproval(input) {
      const auto: Raw = {
        frequency: CYCLE_MONTHS[input.cycle],
        frequency_type: 'months',
        transaction_amount: reais(PLAN_PRICES_CENTS[input.plan][input.cycle]),
        currency_id: 'BRL',
      };
      if (input.startDate) auto.start_date = input.startDate.toISOString();
      return toPreapproval(
        await call('POST', '/preapproval', {
          reason: `FinControl ${PLAN_NAME[input.plan]} ${CYCLE_NAME[input.cycle]}`,
          external_reference: input.userId,
          payer_email: input.payerEmail,
          card_token_id: input.cardTokenId,
          back_url: input.backUrl,
          status: 'authorized',
          auto_recurring: auto,
        }),
      );
    },
    async getPreapproval(preapprovalId) {
      return toPreapproval(await call('GET', `/preapproval/${id(preapprovalId)}`));
    },
    async updatePreapproval(preapprovalId, patch) {
      const body: Raw = {};
      if (patch.status) body.status = patch.status;
      if (patch.cardTokenId) body.card_token_id = patch.cardTokenId;
      if (patch.amountCents !== undefined) {
        body.auto_recurring = {
          transaction_amount: reais(patch.amountCents),
          currency_id: 'BRL',
          ...(patch.frequencyMonths ? { frequency: patch.frequencyMonths, frequency_type: 'months' } : {}),
        };
      }
      return toPreapproval(await call('PUT', `/preapproval/${id(preapprovalId)}`, body));
    },
    async getAuthorizedPayment(paymentId) {
      const r = await call('GET', `/authorized_payments/${id(paymentId)}`);
      const payment = (r.payment ?? {}) as Raw;
      return { id: text(r.id) ?? '', preapprovalId: text(r.preapproval_id), status: text(r.status) ?? 'unknown', paymentStatus: text(payment.status) };
    },
    async createPixOrder(input) {
      const amount = reaisText(PLAN_PRICES_CENTS[input.plan].yearly);
      return toOrder(
        await call(
          'POST',
          '/v1/orders',
          {
            type: 'online',
            processing_mode: 'automatic',
            total_amount: amount,
            external_reference: `pix:${input.userId}:${input.plan}`,
            payer: { email: input.payerEmail, ...(input.payerFirstName ? { first_name: input.payerFirstName } : {}) },
            transactions: { payments: [{ amount, payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
          },
          { 'X-Idempotency-Key': input.idempotencyKey },
        ),
      );
    },
    async getOrder(orderId) {
      return toOrder(await call('GET', `/v1/orders/${id(orderId)}`));
    },
  };
}
```

Run: `npx vitest run src/infra/mercadopago-client.test.ts` — Expected: PASS.

- [ ] **Step 6: O falso dos testes de integração**

No topo de `apps/api/test/helpers/fakes.ts`, junto dos imports que já existem:

```ts
import { createHmac } from 'node:crypto';
import { CYCLE_MONTHS, PLAN_PRICES_CENTS } from '@fincontrol/shared';
import { MercadoPagoError, type MercadoPagoClient, type MpAuthorizedPayment, type MpOrder, type MpPreapproval } from '../../src/infra/mercadopago-client';
```

No fim do arquivo:

```ts
export const WEBHOOK_SECRET = 'segredo-de-teste-123456';

/**
 * Mercado Pago em memória (sub-projeto 25). `refuseCard()` e `goDown()` fazem a próxima chamada falhar uma vez
 * (cartão recusado = 400; fora do ar = 503). Os testes mexem em `preapprovals`, `authorized` e `orders` para simular
 * o que aconteceria lá.
 */
export function fakeMercadoPago() {
  let seq = 0;
  const preapprovals = new Map<string, MpPreapproval>();
  const authorized = new Map<string, MpAuthorizedPayment>();
  const orders = new Map<string, MpOrder>();
  const calls: { op: string; args: unknown[] }[] = [];
  let failNext: MercadoPagoError | null = null;

  function step(op: string, args: unknown[]) {
    calls.push({ op, args });
    const err = failNext;
    failNext = null;
    if (err) throw err;
  }
  function found<T>(map: Map<string, T>, id: string): T {
    const value = map.get(id);
    if (!value) throw new MercadoPagoError(404, null);
    return value;
  }

  const client: MercadoPagoClient = {
    async createPreapproval(input) {
      step('createPreapproval', [input]);
      const p: MpPreapproval = {
        id: `pre_${++seq}`, status: 'authorized', externalReference: input.userId, nextPaymentDate: input.startDate,
        amountCents: PLAN_PRICES_CENTS[input.plan][input.cycle], frequencyMonths: CYCLE_MONTHS[input.cycle],
      };
      preapprovals.set(p.id, p);
      return { ...p };
    },
    async getPreapproval(id) {
      step('getPreapproval', [id]);
      return { ...found(preapprovals, id) };
    },
    async updatePreapproval(id, patch) {
      step('updatePreapproval', [id, patch]);
      const p = found(preapprovals, id);
      if (patch.status) p.status = patch.status;
      if (patch.amountCents !== undefined) p.amountCents = patch.amountCents;
      if (patch.frequencyMonths) p.frequencyMonths = patch.frequencyMonths;
      return { ...p };
    },
    async getAuthorizedPayment(id) {
      step('getAuthorizedPayment', [id]);
      return { ...found(authorized, id) };
    },
    async createPixOrder(input) {
      step('createPixOrder', [input]);
      const o: MpOrder = {
        id: `ORD${++seq}`, status: 'action_required', statusDetail: 'waiting_transfer', externalReference: `pix:${input.userId}:${input.plan}`,
        totalCents: PLAN_PRICES_CENTS[input.plan].yearly, qrCode: '00020126580014br.gov.bcb.pix', qrCodeBase64: 'iVBORw0KGgo=',
      };
      orders.set(o.id, o);
      return { ...o };
    },
    async getOrder(id) {
      step('getOrder', [id]);
      return { ...found(orders, id) };
    },
  };

  return {
    client,
    preapprovals,
    authorized,
    orders,
    calls,
    refuseCard() {
      failNext = new MercadoPagoError(400, 'cc_rejected_other_reason');
    },
    goDown() {
      failNext = new MercadoPagoError(503, null);
    },
  };
}

/** Cabeçalhos de um aviso assinado como o Mercado Pago assina (`ts` em segundos). */
export function signWebhook(dataId: string, opts: { now: Date; requestId?: string; secret?: string }) {
  const ts = String(Math.floor(opts.now.getTime() / 1000));
  const requestId = opts.requestId ?? `req-${dataId}`;
  const v1 = createHmac('sha256', opts.secret ?? WEBHOOK_SECRET).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId };
}
```

Run: `npm run typecheck` (raiz) — Expected: sem erros.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/infra/mercadopago-client.ts apps/api/src/infra/mercadopago-client.test.ts apps/api/src/infra/mercadopago-signature.ts apps/api/src/infra/mercadopago-signature.test.ts apps/api/test/helpers/fakes.ts
git commit -m "feat(api): cliente do Mercado Pago (assinaturas, cobranças e Pix por orders) e conferência do x-signature (sub-projeto 25)"
```

---

### Task 4: Conta nova `incomplete`, a saída do bloqueio pelas rotas de pagamento e a limpeza em 30 dias

**Files:**
- Modify: `apps/api/src/modules/subscriptions/subscriptions.repository.ts`, `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/api/src/modules/profile/provisioning.ts`, `apps/api/src/http/container.ts`, `apps/api/src/http/access.ts`, `apps/api/test/subscriptions.test.ts`, `apps/api/test/subscriptions-cron.test.ts`, `apps/api/test/plans-access.test.ts`

**Interfaces:**
- Consumes: `effectivePlan` com `incomplete` (Task 2).
- Produces: `createInitialSubscription(tx, claims, opts: { now: Date; courtesyEmails: readonly string[]; enforced: boolean })`; `createProvisioner(db, opts: { clock; courtesyEmails; enforced: boolean })`; `repo.find` devolvendo também `createdAt`, `providerRef`, `paymentMethod`, `cardLast4`, `pendingPlan`, `pendingCycle` e `canceledAt`; `repo.expiredBefore` e `repo.stillExpiredBefore` cobrindo `incomplete` pela `createdAt`; `openWhenBlocked` liberando `POST /billing/...`.

- [ ] **Step 1: Testes**

Em `apps/api/test/subscriptions.test.ts`, troque o teste `'conta nova começa com 7 dias de teste do Pro e entra no histórico de teste (P3, P9)'` por:

```ts
  it('conta nova com a chave ligada nasce aguardando pagamento; o teste só começa com o cartão (sub-projeto 25, M5)', async () => {
    const user = await newUser({ email: 'nova@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', trialEndsAt: null });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('nova@fincontrol.dev') } })).toBe(0);
  });

  it('com a chave desligada, a conta nova continua nascendo no teste, como no sub-projeto 24 (critério 8)', async () => {
    const off = buildTestApp({ config: { ...config, BILLING_ENFORCED: false } }).app;
    const user = await newUser({ email: 'desligada@fincontrol.dev' });
    await request(off).get('/api/v1/me').set(user.auth).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) });
  });

  it('aguardando pagamento: 402 no app, mas o resumo passa e a data de exclusão conta da criação', async () => {
    const user = await newUser({ email: 'aguarda@fincontrol.dev' });
    await request(app).get('/api/v1/accounts').set(user.auth).expect(402);
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'incomplete', plan: 'blocked' });
    const created = (await row(user.id))!.createdAt;
    expect(res.body.deleteAt).toBe(new Date(created.getTime() + 30 * DAY_MS).toISOString());
  });
```

(A `createdAt` vem do `now()` do banco, não do `FIXED_NOW`, por isso o teste lê a linha.) O teste `'duas requisições ao mesmo tempo no primeiro acesso criam uma linha só'` passa a esperar `{ status: 'incomplete' }`. O teste da conta antiga sem linha e os de cortesia continuam iguais.

Em `apps/api/test/subscriptions-cron.test.ts`, acrescente (com o mesmo `app` e o mesmo cabeçalho do cron que o arquivo já usa):

```ts
  it('apaga a conta aguardando pagamento 30 dias depois de criada (M5), e não a de 29 dias', async () => {
    const old = await newUser({ email: 'velha@fincontrol.dev' });
    const young = await newUser({ email: 'novinha@fincontrol.dev' });
    for (const u of [old, young]) await request(app).get('/api/v1/me').set(u.auth).expect(200);
    await testDb.subscription.update({ where: { userId: old.id }, data: { createdAt: new Date(FIXED_NOW.getTime() - 31 * DAY_MS) } });
    await testDb.subscription.update({ where: { userId: young.id }, data: { createdAt: new Date(FIXED_NOW.getTime() - 29 * DAY_MS) } });
    const res = await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(res.body).toMatchObject({ deleted: 1 });
    expect(await testDb.profile.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: young.id } })).not.toBeNull();
  });
```

Os testes do SP24 que criam conta com a chave ligada e contam com o `trial` automático (em `subscriptions-cron.test.ts` e `plans-access.test.ts`) passam a pôr a conta em `trial` no banco antes do que testam:

```ts
await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'trial', trialEndsAt: new Date(FIXED_NOW.getTime() + 7 * DAY_MS) } });
```

Para achar exatamente quais são, rode `npx vitest run test/subscriptions-cron.test.ts test/plans-access.test.ts` depois do passo 3 e ajuste só os que falharem por causa do `incomplete`.

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/subscriptions.test.ts test/subscriptions-cron.test.ts` — Expected: FAIL (a conta nasce `trial`; a `incomplete` velha não é apagada).

- [ ] **Step 3: Conta nova**

Em `subscriptions.repository.ts`, troque `createInitialSubscription`:

```ts
/**
 * A linha da conta nova (P3, P8, P9; sub-projeto 25, M5), na mesma transação que cria o perfil. Cortesia pela lista;
 * se o e-mail já testou, nasce bloqueada. Senão: com a chave ligada, "aguardando pagamento" (o teste começa quando o
 * cartão é cadastrado); desligada, o teste de 7 dias como no sub-projeto 24. A demo não tem linha (P10).
 */
export async function createInitialSubscription(
  tx: DbClient,
  claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>,
  opts: { now: Date; courtesyEmails: readonly string[]; enforced: boolean },
): Promise<void> {
  if (claims.isAnonymous) return;
  const email = normalize(claims.email);
  let data: Prisma.SubscriptionCreateManyInput;
  if (email && opts.courtesyEmails.includes(email)) {
    data = { userId: claims.userId, status: 'courtesy' };
  } else if (opts.enforced) {
    const used = email !== null && (await tx.trialHistory.count({ where: { emailHash: emailHash(email) } })) > 0;
    data = used ? { userId: claims.userId, status: 'expired', expiredAt: opts.now } : { userId: claims.userId, status: 'incomplete' };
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
```

Troque o `SELECT`:

```ts
const SELECT = {
  status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true, createdAt: true,
  providerRef: true, paymentMethod: true, cardLast4: true, pendingPlan: true, pendingCycle: true, canceledAt: true,
} as const;
```

O `createInitial` do repositório passa o `enforced` adiante:

```ts
    async createInitial(
      claims: Pick<AuthClaims, 'userId' | 'email' | 'isAnonymous'>,
      opts: { now: Date; courtesyEmails: readonly string[]; enforced: boolean },
    ): Promise<void> {
      await db.$transaction((tx) => createInitialSubscription(tx, claims, opts));
    },
```

e, no `subscriptions.service.ts`, dentro do `load`: `await deps.repo.createInitial(claims, { now, courtesyEmails: deps.courtesyEmails, enforced: true });`.

O `setCourtesy` e o `leaveCourtesy` também zeram o que estava agendado (uma conta que vira cortesia não guarda mudança velha). Troque o `NO_DATES`:

```ts
const NO_DATES = {
  plan: null, billingCycle: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null, pendingPlan: null, pendingCycle: null,
} as const;
```

- [ ] **Step 4: Limpeza das `incomplete`**

No mesmo repositório, troque `stillExpiredBefore` e `expiredBefore`:

```ts
    /** Releitura dentro da transação da exclusão: ainda sem plano e com os 30 dias vencidos antes de `cutoff`? */
    async stillExpiredBefore(tx: DbClient, userId: string, cutoff: Date): Promise<boolean> {
      const sub = await tx.subscription.findUnique({ where: { userId }, select: { status: true, expiredAt: true, createdAt: true } });
      if (sub?.status === 'expired') return sub.expiredAt !== null && sub.expiredAt < cutoff;
      return sub?.status === 'incomplete' && sub.createdAt < cutoff;
    },
    async expiredBefore(cutoff: Date, limit: number): Promise<string[]> {
      const rows = await db.subscription.findMany({
        // `expired` há 30 dias, ou `incomplete` criada há 30 dias (sub-projeto 25, M5). Pela última mudança: quem
        // falhou foi para o fim da fila (`touch`), e o lote nunca trava nas mesmas contas.
        where: { OR: [{ status: 'expired', expiredAt: { lt: cutoff } }, { status: 'incomplete', createdAt: { lt: cutoff } }] },
        select: { userId: true },
        orderBy: [{ updatedAt: 'asc' }, { userId: 'asc' }],
        take: limit,
      });
      return rows.map((r) => r.userId);
    },
```

A rotina diária respeita a tolerância de cobrança (Task 2): a assinatura do cartão em vigor só vira `expired` 3 dias depois do fim, e o `expired_at` é o fim da tolerância (a carência de 30 dias conta daí). Troque o `expireDue` (importe `BILLING_GRACE_DAYS` de `../../domain/plans`):

```ts
    /**
     * Teste ou período pago que acabou vira `expired`, com o momento em que o acesso acabou (a carência conta daí).
     * Assinatura do cartão em vigor: só depois da tolerância de cobrança (sub-projeto 25), como no `effectivePlan`.
     */
    expireDue(now: Date): Promise<{ userId: string; expiredAt: Date }[]> {
      return db.$queryRaw<{ userId: string; expiredAt: Date }[]>`
        WITH due AS (
          SELECT "user_id",
                 CASE WHEN "status" = 'trial' THEN "trial_ends_at" ELSE "current_period_end" END
                   + CASE WHEN "payment_method" = 'card' AND "provider_ref" IS NOT NULL AND "canceled_at" IS NULL
                          THEN make_interval(days => ${BILLING_GRACE_DAYS}::int) ELSE interval '0' END AS "ends_at"
          FROM "subscriptions"
          WHERE ("status" = 'trial' AND "trial_ends_at" IS NOT NULL) OR ("status" = 'active' AND "current_period_end" IS NOT NULL)
        )
        UPDATE "subscriptions" s
        SET "status" = 'expired', "expired_at" = due."ends_at", "plan" = NULL, "billing_cycle" = NULL, "updated_at" = now()
        FROM due
        WHERE s."user_id" = due."user_id" AND due."ends_at" <= ${now}
        RETURNING s."user_id"::text AS "userId", s."expired_at" AS "expiredAt"`;
    },
```

E o teste, em `apps/api/test/subscriptions-cron.test.ts`:

```ts
  it('tolerância de cobrança: cartão em vigor só expira 3 dias depois do fim; cancelado expira no fim', async () => {
    const live = await newUser({ email: 'tolerancia@fincontrol.dev' });
    const gone = await newUser({ email: 'cancelado@fincontrol.dev' });
    for (const u of [live, gone]) await request(app).get('/api/v1/me').set(u.auth).expect(200);
    const end = new Date(FIXED_NOW.getTime() - 2 * DAY_MS);
    const base = { status: 'active' as const, plan: 'pro' as const, billingCycle: 'monthly' as const, currentPeriodEnd: end, paymentMethod: 'card' as const };
    await testDb.subscription.update({ where: { userId: live.id }, data: { ...base, providerRef: 'pre_1' } });
    await testDb.subscription.update({ where: { userId: gone.id }, data: { ...base, providerRef: 'pre_2', canceledAt: end } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await testDb.subscription.findUnique({ where: { userId: live.id } })).toMatchObject({ status: 'active' });
    expect(await testDb.subscription.findUnique({ where: { userId: gone.id } })).toMatchObject({ status: 'expired', expiredAt: end });
    await testDb.subscription.update({ where: { userId: live.id }, data: { currentPeriodEnd: new Date(FIXED_NOW.getTime() - 3 * DAY_MS) } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await testDb.subscription.findUnique({ where: { userId: live.id } })).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });
```

No `load` do serviço, a conta `incomplete` já lembrada como excluída também recebe 401 (mesmo motivo do `expired`):

```ts
    if ((sub?.status === 'expired' || sub?.status === 'incomplete') && (await deps.repo.isRemembered(claims.userId))) throw new UnauthorizedError();
```

- [ ] **Step 5: Provisionamento**

Em `apps/api/src/modules/profile/provisioning.ts`, a assinatura do `createProvisioner` ganha `enforced`:

```ts
export function createProvisioner(db: Db, opts: { clock: () => Date; courtesyEmails: readonly string[]; enforced: boolean }): Provisioner {
```

e a chamada vira: `await createInitialSubscription(tx, claims, { now: opts.clock(), courtesyEmails: opts.courtesyEmails, enforced: opts.enforced });`.

Em `apps/api/src/http/container.ts`:

```ts
  const provisioner = createProvisioner(deps.db, { clock: deps.clock, courtesyEmails: deps.config.COURTESY_EMAILS, enforced: deps.config.BILLING_ENFORCED });
```

- [ ] **Step 6: Rotas de pagamento abertas no bloqueio**

Em `apps/api/src/http/access.ts`, troque `openWhenBlocked`:

```ts
/**
 * O que a conta bloqueada ainda faz (P4, LGPD): ver o perfil e a assinatura, baixar os dados, excluir a conta e
 * pagar (sub-projeto 25: as rotas de pagamento são a saída do bloqueio).
 */
function openWhenBlocked(method: string, path: string): boolean {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (p === '/me') return method === 'GET' || method === 'DELETE';
  if (p.startsWith('/billing/')) return method === 'POST';
  return (p === '/me/subscription' || p === '/me/export') && method === 'GET';
}
```

E, em `apps/api/test/plans-access.test.ts`, um teste do que passa a ficar aberto:

```ts
  it('conta bloqueada chega às rotas de pagamento (sub-projeto 25): 404 aqui, nunca 402', async () => {
    const user = await newUser({ email: 'pagar@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    // As rotas chegam na Task 5; até lá, passar do bloqueio é dar 404 (e não 402).
    await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(404);
    await request(app).get('/api/v1/billing/pix').set(user.auth).expect(402);
  });
```

(Use os nomes `app`/`newUser`/`testDb` do arquivo. Na Task 5, o primeiro `expect(404)` vira `expect(503)`: o app de teste desse arquivo não tem Mercado Pago.)

- [ ] **Step 7: Ver passar**

Run: `npm test -w @fincontrol/api` (raiz) — Expected: tudo passa.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src apps/api/test
git commit -m "feat(api): conta nova aguardando pagamento com a chave ligada, rotas de pagamento abertas no bloqueio e limpeza em 30 dias (sub-projeto 25)"
```

---

### Task 5: Assinar no cartão e gerar o Pix (`POST /billing/subscribe` e `/billing/pix`)

**Files:**
- Create: `apps/api/src/modules/billing/billing.repository.ts`, `apps/api/src/modules/billing/billing.service.ts`, `apps/api/src/modules/billing/billing.routes.ts`, `apps/api/test/billing.test.ts`
- Modify: `apps/api/src/http/errors.ts`, `apps/api/src/http/deps.ts`, `apps/api/src/http/container.ts`, `apps/api/src/http/routes.ts`, `apps/api/test/plans-access.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4; `lockProfile`; `emailHash`; `trialEndFrom`.
- Produces: `ServiceUnavailableError(detail)` (503); `AppDeps.mercadoPago?: MercadoPagoClient`; `createBillingRepository(db: Db)` com `find` e `subscribeLocked<T>(userId, fn: (ops: SubscribeOps) => Promise<T>): Promise<T | null>` (`SubscribeOps = { read(); claimTrial(hash, now): Promise<boolean>; saveCard(data): Promise<void> }`; nulo = conta já apagada) (e os das Tasks 6 a 8); `createBillingService(deps: BillingServiceDeps)` com `subscribe(claims, input: SubscribeInput): Promise<void>` e `pix(claims, input: PixInput): Promise<PixChargeDTO>` (e os das Tasks 6 a 8); `billingRouter(service, subscriptions, opts)`; `container.billing` e `container.mercadoPago`.

- [ ] **Step 1: Testes**

`apps/api/test/billing.test.ts`:

```ts
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { emailHash } from '../src/modules/subscriptions/subscriptions.repository';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok_aprovado', cardLast4: '4242' };
type App = ReturnType<typeof buildTestApp>['app'];

function setup() {
  const mp = fakeMercadoPago();
  const { app } = buildTestApp({ config, mercadoPago: mp.client });
  return { app, mp };
}

async function freshUser(app: App, email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  return user;
}

describe('POST /billing/subscribe (sub-projeto 25)', () => {
  beforeEach(resetDb);

  it('cartão aprovado: teste de 7 dias com a assinatura criada e a primeira cobrança no fim do teste (critério 1)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'assina@fincontrol.dev');
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const trialEnd = new Date(FIXED_NOW.getTime() + 7 * DAY_MS);
    expect(mp.calls[0]).toMatchObject({
      op: 'createPreapproval',
      args: [expect.objectContaining({ userId: user.id, plan: 'pro', cycle: 'monthly', cardTokenId: 'tok_aprovado', payerEmail: 'assina@fincontrol.dev', startDate: trialEnd })],
    });
    expect(await row(user.id)).toMatchObject({
      status: 'trial', trialEndsAt: trialEnd, plan: 'pro', billingCycle: 'monthly', provider: 'mercadopago', providerRef: 'pre_1', paymentMethod: 'card', cardLast4: '4242',
    });
    expect(res.body).toMatchObject({ status: 'trial', plan: 'pro', trialDaysLeft: 7 });
    expect(await testDb.trialHistory.count({ where: { emailHash: emailHash('assina@fincontrol.dev') } })).toBe(1);
  });

  it('cartão recusado: continua aguardando, mensagem em português e o teste não é gasto (critério 1)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'recusado@fincontrol.dev');
    mp.refuseCard();
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(422);
    expect(res.body.detail).toBe('Cartão recusado. Confira os dados ou use outro cartão.');
    expect(await row(user.id)).toMatchObject({ status: 'incomplete', providerRef: null });
    expect(await testDb.trialHistory.count()).toBe(0);
  });

  it('Mercado Pago fora do ar: 503 com a mensagem de indisponível', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'foradoar@fincontrol.dev');
    mp.goDown();
    const res = await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
    expect(res.body.detail).toBe('O pagamento está indisponível agora. Tente de novo em alguns minutos.');
  });

  it('quem volta depois de expirar assina sem teste: cobrança na hora, e o estado muda só com o aviso', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'volta@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: FIXED_NOW } });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ startDate: null, plan: 'essential', cycle: 'yearly' });
    expect(await row(user.id)).toMatchObject({ status: 'expired', providerRef: 'pre_1', paymentMethod: 'card' });
  });

  it('o e-mail que já testou nasce bloqueado e assina sem outro teste', async () => {
    const { app, mp } = setup();
    await testDb.trialHistory.create({ data: { emailHash: emailHash('ja@fincontrol.dev'), usedAt: FIXED_NOW } });
    const user = await freshUser(app, 'ja@fincontrol.dev');
    expect(await row(user.id)).toMatchObject({ status: 'expired' });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ startDate: null });
  });

  it('dois "Assinar" ao mesmo tempo: uma assinatura só no Mercado Pago, e o teste não se perde (Review Focus 4)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'dois@fincontrol.dev');
    const [a, b] = await Promise.all([
      request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card),
      request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body.detail).toMatch(/Sua conta já tem um plano/);
    expect(mp.calls.filter((c) => c.op === 'createPreapproval')).toHaveLength(1);
    expect(await row(user.id)).toMatchObject({ status: 'trial', providerRef: 'pre_1' });
    expect(await testDb.trialHistory.count()).toBe(1);
  });

  it('quem já tem plano recebe 409; a demo, 403; corpo inválido, 400', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'ativo@fincontrol.dev');
    await testDb.subscription.update({
      where: { userId: user.id }, data: { status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: new Date(FIXED_NOW.getTime() + 10 * DAY_MS) },
    });
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(409);
    const visitor = await newUser({ isAnonymous: true });
    await request(app).post('/api/v1/billing/subscribe').set(visitor.auth).send(card).expect(403);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ plan: 'pro' }).expect(400);
  });

  it('sandbox: o e-mail do comprador de teste substitui o da conta', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_TEST_PAYER_EMAIL: 'test_user_9@testuser.com' }, mercadoPago: mp.client });
    const user = await freshUser(app, 'sandbox@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ payerEmail: 'test_user_9@testuser.com' });
  });

  it('sem Mercado Pago configurado: 503', async () => {
    const { app } = buildTestApp({ config: { ...config, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined } });
    const user = await freshUser(app, 'semmp@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(503);
  });
});

describe('POST /billing/pix (sub-projeto 25, M4)', () => {
  beforeEach(resetDb);

  it('devolve o QR code do anual sem mudar o estado (critério 2)', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'pix@fincontrol.dev');
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'essential' }).expect(200);
    expect(res.body).toEqual({
      orderId: 'ORD1', qrCode: '00020126580014br.gov.bcb.pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: new Date(FIXED_NOW.getTime() + 30 * 60 * 1000).toISOString(),
    });
    expect(mp.calls[0]!.args[0]).toMatchObject({ userId: user.id, plan: 'essential', payerEmail: 'pix@fincontrol.dev' });
    expect((mp.calls[0]!.args[0] as { payerFirstName?: string }).payerFirstName).toBeUndefined();
    expect(await row(user.id)).toMatchObject({ status: 'incomplete' });
  });

  it('no sandbox, o pagador é o comprador de teste com o nome APRO (aprova o Pix de teste)', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_TEST_PAYER_EMAIL: 'test_user_9@testuser.com' }, mercadoPago: mp.client });
    const user = await freshUser(app, 'pixsandbox@fincontrol.dev');
    await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    expect(mp.calls[0]!.args[0]).toMatchObject({ payerEmail: 'test_user_9@testuser.com', payerFirstName: 'APRO' });
  });

  it('assinatura no cartão em vigor: 409 pedindo para cancelar antes', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'pixcartao@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(409);
    expect(res.body.detail).toMatch(/cancele a assinatura/i);
  });
});
```

Em `apps/api/test/plans-access.test.ts`, no teste da Task 4, troque o `expect(404)` por `expect(503)`.

- [ ] **Step 2: Ver falhar**

Run (em `apps/api`): `npx vitest run test/billing.test.ts` — Expected: FAIL (`mercadoPago` não existe em `AppDeps`; 404 nas rotas).

- [ ] **Step 3: Erro 503 e dependência**

Em `apps/api/src/http/errors.ts`, depois de `UnprocessableError`:

```ts
/** Sub-projeto 25: o Mercado Pago não respondeu ou não está configurado. */
export class ServiceUnavailableError extends AppError {
  constructor(detail: string) {
    super(503, 'Serviço indisponível', detail);
  }
}
```

Em `apps/api/src/http/deps.ts`, `import type { MercadoPagoClient } from '../infra/mercadopago-client';` e, no tipo:

```ts
  /** Mercado Pago; nos testes, um falso. Sem ele, o container usa o cliente HTTP com `MP_ACCESS_TOKEN` (se houver). */
  mercadoPago?: MercadoPagoClient;
```

- [ ] **Step 4: Repositório da cobrança**

`apps/api/src/modules/billing/billing.repository.ts`:

```ts
import type { BillingCycle, PaidPlan } from '@fincontrol/shared';
import type { SubscriptionState } from '../../domain/plans';
import type { Db } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';

const SELECT = {
  status: true, plan: true, billingCycle: true, trialEndsAt: true, currentPeriodEnd: true, expiredAt: true, createdAt: true,
  providerRef: true, paymentMethod: true, cardLast4: true, pendingPlan: true, pendingCycle: true, canceledAt: true,
} as const;

/**
 * Escritas da cobrança (sub-projeto 25). Toda mudança de estado pega a trava do perfil (a mesma da criação, da
 * exclusão e da rotina diária) e confere que a conta não foi apagada no meio.
 */
export function createBillingRepository(db: Db) {
  return {
    find(userId: string): Promise<SubscriptionState | null> {
      return db.subscription.findUnique({ where: { userId }, select: SELECT });
    },
    /**
     * Assinar (Review Focus 4): a conta fica travada durante a chamada ao Mercado Pago (até 10 s, o limite do cliente).
     * Dois "Assinar" ao mesmo tempo viram um: o segundo espera e lê o estado novo. Se algo lançar (cartão recusado,
     * Mercado Pago fora do ar), a transação desfaz a reserva do teste sozinha. Nulo = a conta já foi apagada.
     */
    subscribeLocked<T>(userId: string, fn: (ops: SubscribeOps) => Promise<T>): Promise<T | null> {
      return db.$transaction(
        async (tx) => {
          await lockProfile(tx, userId);
          if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return null;
          return fn({
            read: () => tx.subscription.findUnique({ where: { userId }, select: SELECT }),
            // P9: `skipDuplicates` + `count`, como na criação da conta.
            claimTrial: async (emailHash, now) => (await tx.trialHistory.createMany({ data: [{ emailHash, usedAt: now }], skipDuplicates: true })).count === 1,
            saveCard: async (data) => {
              await tx.subscription.update({
                where: { userId },
                data: {
                  ...(data.trialEndsAt ? { status: 'trial', trialEndsAt: data.trialEndsAt } : {}),
                  plan: data.plan, billingCycle: data.cycle, pendingPlan: null, pendingCycle: null,
                  provider: 'mercadopago', providerRef: data.providerRef, paymentMethod: 'card', cardLast4: data.cardLast4, canceledAt: null,
                },
              });
            },
          });
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    },
  };
}

/** O que o `subscribe` faz dentro da trava. */
export type SubscribeOps = {
  read(): Promise<SubscriptionState | null>;
  /** Reserva o teste do e-mail. Falso se o e-mail já testou. */
  claimTrial(emailHash: string, now: Date): Promise<boolean>;
  /** Com `trialEndsAt`, vira `trial`; sem, fica como está até o aviso da primeira cobrança. */
  saveCard(data: { trialEndsAt: Date | null; plan: PaidPlan; cycle: BillingCycle; providerRef: string; cardLast4: string | null }): Promise<void>;
};

export type BillingRepository = ReturnType<typeof createBillingRepository>;
```

(Segurar uma conexão por até 10 s numa chamada externa é aceitável aqui: só acontece ao assinar, uma vez por conta, e o pool do Supabase tem folga para isso. A alternativa, criar duas assinaturas e cancelar uma, cobraria a validação do cartão duas vezes e podia tirar o teste de quem tinha direito.)

- [ ] **Step 5: Serviço da cobrança**

`apps/api/src/modules/billing/billing.service.ts`:

```ts
import { randomUUID } from 'node:crypto';
import type { PixChargeDTO, PixInput, SubscribeInput } from '@fincontrol/shared';
import { trialEndFrom, type SubscriptionState } from '../../domain/plans';
import { ConflictError, ForbiddenError, ServiceUnavailableError, UnprocessableError } from '../../http/errors';
import type { Logger } from '../../infra/logger';
import { MercadoPagoError, type MercadoPagoClient } from '../../infra/mercadopago-client';
import type { AuthClaims } from '../../infra/token-verifier';
import { emailHash } from '../subscriptions/subscriptions.repository';
import type { BillingRepository } from './billing.repository';

export const REFUSED = 'Cartão recusado. Confira os dados ou use outro cartão.';
export const UNAVAILABLE = 'O pagamento está indisponível agora. Tente de novo em alguns minutos.';
const PIX_MINUTES = 30;

export type BillingServiceDeps = {
  repo: BillingRepository;
  mp: MercadoPagoClient | null;
  clock: () => Date;
  logger: Logger;
  webOrigin: string;
  /** Só no sandbox (M10): o comprador de teste no lugar do e-mail da conta. */
  testPayerEmail: string | null;
  webhookSecret: string | null;
};

export function createBillingService(deps: BillingServiceDeps) {
  function client(): MercadoPagoClient {
    if (!deps.mp) throw new ServiceUnavailableError(UNAVAILABLE);
    return deps.mp;
  }

  /** Converte o erro do Mercado Pago na mensagem em português. Nos logs, só o status e o código (nunca o corpo nem o token). */
  function translate(err: unknown, refusedMessage: string): Error {
    if (err instanceof MercadoPagoError && err.refused) {
      deps.logger.warn({ status: err.status, code: err.code }, 'Mercado Pago recusou');
      return new UnprocessableError(refusedMessage);
    }
    deps.logger.error({ status: err instanceof MercadoPagoError ? err.status : undefined, name: err instanceof Error ? err.name : undefined }, 'falha ao falar com o Mercado Pago');
    return new ServiceUnavailableError(UNAVAILABLE);
  }

  async function callMp<T>(fn: () => Promise<T>, refusedMessage: string): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw translate(err, refusedMessage);
    }
  }

  function payerEmail(claims: AuthClaims): string {
    const email = deps.testPayerEmail ?? claims.email?.trim();
    if (!email) throw new UnprocessableError('Sua conta precisa de um e-mail para assinar.');
    return email;
  }

  async function current(claims: AuthClaims): Promise<SubscriptionState> {
    if (claims.isAnonymous) throw new ForbiddenError('A conta demo não assina planos. Crie sua conta para assinar.');
    const sub = await deps.repo.find(claims.userId);
    if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
    return sub;
  }

  /** Assinatura do cartão em vigor (não cancelada). */
  const cardLive = (sub: SubscriptionState): boolean =>
    sub.paymentMethod === 'card' && !!sub.providerRef && !sub.canceledAt && (sub.status === 'trial' || sub.status === 'active');

  return {
    /**
     * M3 e M5: cria a assinatura do cartão. `incomplete` com o teste livre vira `trial` de 7 dias, com a primeira
     * cobrança no fim dele; quem já testou ou está `expired` é cobrado na hora, e o estado muda com o aviso da cobrança.
     */
    async subscribe(claims: AuthClaims, input: SubscribeInput): Promise<void> {
      const mp = client();
      if (claims.isAnonymous) throw new ForbiddenError('A conta demo não assina planos. Crie sua conta para assinar.');
      const email = payerEmail(claims);
      const hash = claims.email ? emailHash(claims.email) : null;
      // Tudo sob a trava da conta (Review Focus 4). Um erro aqui dentro desfaz a reserva do teste.
      const done = await deps.repo.subscribeLocked(claims.userId, async (ops) => {
        const sub = await ops.read();
        if (!sub) throw new ConflictError('Não achamos sua assinatura. Recarregue a página.');
        if (sub.status !== 'incomplete' && sub.status !== 'expired') {
          throw new ConflictError('Sua conta já tem um plano. Para mudar, use "Trocar plano" no Perfil.');
        }
        const now = deps.clock();
        const trial = sub.status === 'incomplete' && (hash === null || (await ops.claimTrial(hash, now)));
        const startDate = trial ? trialEndFrom(now) : null;
        const pre = await callMp(
          () =>
            mp.createPreapproval({
              userId: claims.userId, plan: input.plan, cycle: input.cycle, cardTokenId: input.cardToken, payerEmail: email, startDate, backUrl: `${deps.webOrigin}/perfil`,
            }),
          REFUSED,
        );
        await ops.saveCard({ trialEndsAt: startDate, plan: input.plan, cycle: input.cycle, providerRef: pre.id, cardLast4: input.cardLast4 ?? null });
        return { preapprovalId: pre.id, trial };
      });
      if (!done) throw new ConflictError('Sua conta foi excluída.');
      deps.logger.info({ userId: claims.userId, ...done }, 'assinatura no cartão criada');
    },

    /** M4: QR code do Pix anual. O estado só muda com o aviso de pagamento aprovado. */
    async pix(claims: AuthClaims, input: PixInput): Promise<PixChargeDTO> {
      const mp = client();
      const sub = await current(claims);
      if (cardLive(sub)) throw new ConflictError('Sua assinatura é no cartão. Para pagar no Pix, cancele a assinatura no Perfil primeiro.');
      if (sub.status === 'courtesy') throw new ConflictError('Sua conta já tem o Pro de cortesia.');
      const email = payerEmail(claims);
      const now = deps.clock();
      const order = await callMp(
        () =>
          mp.createPixOrder({
            userId: claims.userId, plan: input.plan, payerEmail: email, idempotencyKey: randomUUID(),
            // Só no sandbox: o nome APRO faz o Mercado Pago aprovar o Pix de teste sozinho.
            ...(deps.testPayerEmail ? { payerFirstName: 'APRO' } : {}),
          }),
        'Não foi possível gerar o Pix agora. Tente de novo em alguns minutos.',
      );
      if (!order.qrCode || !order.qrCodeBase64) {
        deps.logger.error({ orderId: order.id }, 'order do Pix sem QR code');
        throw new ServiceUnavailableError(UNAVAILABLE);
      }
      deps.logger.info({ userId: claims.userId, orderId: order.id }, 'Pix anual gerado');
      return { orderId: order.id, qrCode: order.qrCode, qrCodeBase64: order.qrCodeBase64, expiresAt: new Date(now.getTime() + PIX_MINUTES * 60_000).toISOString() };
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
```

- [ ] **Step 6: Rotas e ligação**

`apps/api/src/modules/billing/billing.routes.ts`:

```ts
import { pixSchema, subscribeSchema } from '@fincontrol/shared';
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
  return r;
}
```

Em `apps/api/src/http/container.ts`:

```ts
import { createMercadoPagoClient } from '../infra/mercadopago-client';
import { createBillingRepository } from '../modules/billing/billing.repository';
import { createBillingService } from '../modules/billing/billing.service';
```

Logo no começo do `buildContainer` (antes do `provisioner` e do `profile`, porque a Task 7 passa o `billing` para o perfil e a Task 9 usa o `mercadoPago` nas assinaturas):

```ts
  const { MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET, MP_TEST_PAYER_EMAIL } = deps.config;
  // O `deps.fetchFn` é do Banco Central e não é reaproveitado: um teste do BCB nunca fala com o Mercado Pago.
  const mercadoPago = deps.mercadoPago ?? (MP_ACCESS_TOKEN ? createMercadoPagoClient({ accessToken: MP_ACCESS_TOKEN }) : null);
  const billing = createBillingService({
    repo: createBillingRepository(deps.db), mp: mercadoPago, clock: deps.clock, logger: deps.logger, webOrigin: deps.config.WEB_ORIGIN,
    testPayerEmail: MP_TEST_PAYER_EMAIL ?? null, webhookSecret: MP_WEBHOOK_SECRET ?? null,
  });
```

e acrescente `billing, mercadoPago` ao objeto devolvido.

Em `apps/api/src/http/routes.ts`, `import { billingRouter } from '../modules/billing/billing.routes';` e, logo depois da linha do `/me`:

```ts
  api.use('/billing', billingRouter(c.billing, c.subscriptions, opts));
```

- [ ] **Step 7: Ver passar**

Run: `npx vitest run test/billing.test.ts test/plans-access.test.ts` — Expected: PASS. Depois `npm test -w @fincontrol/api` (raiz) — Expected: tudo passa.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src apps/api/test
git commit -m "feat(api): assinar no cartão com 7 dias de teste e gerar o Pix anual pelo Mercado Pago (sub-projeto 25)"
```

---

### Task 6: Trocar plano, cancelar e trocar o cartão (M7, M8)

**Files:**
- Modify: `apps/api/src/modules/billing/billing.repository.ts`, `billing.service.ts`, `billing.routes.ts`, `apps/api/test/billing.test.ts`

**Interfaces:**
- Consumes: Task 5.
- Produces: `repo.applyChange(userId, providerRef, data: { plan; cycle; pendingPlan; pendingCycle }): Promise<boolean>`, `repo.markCanceled(userId, providerRef, now): Promise<boolean>`, `repo.setCard(userId, providerRef, cardLast4): Promise<boolean>`; `service.change(claims, input: ChangePlanInput)`, `service.cancel(claims)`, `service.card(claims, input: CardInput)`.

- [ ] **Step 1: Testes**

No fim de `apps/api/test/billing.test.ts`:

```ts
describe('trocar plano, cancelar e trocar cartão (M7, M8; critérios 5 e 6)', () => {
  beforeEach(resetDb);

  async function activeCard(app: App, email: string, plan: 'essential' | 'pro', cycle: 'monthly' | 'yearly' = 'monthly') {
    const user = await freshUser(app, email);
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send({ ...card, plan, cycle }).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + 20 * DAY_MS) } });
    return user;
  }

  it('upgrade Essencial → Pro: Pro na hora e o valor novo na próxima cobrança', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'upgrade@fincontrol.dev', 'essential');
    const res = await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { amountCents: 1999, frequencyMonths: 1 }] });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', pendingPlan: null, pendingCycle: null });
    expect(res.body).toMatchObject({ plan: 'pro' });
  });

  it('downgrade e troca de ciclo ficam agendados para a renovação', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'downgrade@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { amountCents: 10990, frequencyMonths: 12 }] });
    expect(await row(user.id)).toMatchObject({ plan: 'pro', billingCycle: 'monthly', pendingPlan: 'essential', pendingCycle: 'yearly' });
  });

  it('no teste, a troca vale na hora (ainda não houve cobrança)', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'notestetroca@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial', plan: 'essential', billingCycle: 'yearly', pendingPlan: null });
  });

  it('a mesma escolha não chama o Mercado Pago', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'igual@fincontrol.dev', 'pro');
    const before = mp.calls.length;
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(200);
    expect(mp.calls.length).toBe(before);
  });

  it('cancelar mantém o acesso até o fim do período (critério 6)', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cancela@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await row(user.id)).toMatchObject({ status: 'active', canceledAt: FIXED_NOW });
    await request(app).get('/api/v1/accounts').set(user.auth).expect(200);
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(409);
  });

  it('trocar o cartão manda o token novo e guarda só o final (critério 6)', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cartao@fincontrol.dev', 'pro');
    await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'tok_novo', cardLast4: '1111' }).expect(200);
    expect(mp.calls.at(-1)).toMatchObject({ op: 'updatePreapproval', args: ['pre_1', { cardTokenId: 'tok_novo' }] });
    expect(await row(user.id)).toMatchObject({ cardLast4: '1111' });
  });

  it('cartão novo recusado: 422 e o final antigo fica', async () => {
    const { app, mp } = setup();
    const user = await activeCard(app, 'cartaoruim@fincontrol.dev', 'pro');
    mp.refuseCard();
    const res = await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'tok_ruim', cardLast4: '0000' }).expect(422);
    expect(res.body.detail).toBe('Cartão recusado. Confira os dados ou use outro cartão.');
    expect(await row(user.id)).toMatchObject({ cardLast4: '4242' });
  });

  it('sem assinatura no cartão (aguardando, Pix, cortesia): 409 em trocar, cancelar e cartão', async () => {
    const { app } = setup();
    const user = await freshUser(app, 'semcartao@fincontrol.dev');
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'pro', cycle: 'monthly' }).expect(409);
    await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(409);
    await request(app).post('/api/v1/billing/card').set(user.auth).send({ cardToken: 'x' }).expect(409);
  });
});
```

- [ ] **Step 2: Ver falhar**

Run: `npx vitest run test/billing.test.ts -t "trocar plano"` — Expected: FAIL (404).

- [ ] **Step 3: Repositório**

Em `billing.repository.ts`, troque `import type { Db } from '../../infra/prisma';` por `import type { Db, DbClient } from '../../infra/prisma';` e acrescente, no começo de `createBillingRepository` (antes do `return {`), o ajudante que as escritas desta task e da Task 8 usam:

```ts
  /** Uma escrita sob a trava do perfil; `gone` se a conta já foi apagada. */
  function locked<T>(userId: string, fn: (tx: DbClient) => Promise<T>, gone: T): Promise<T> {
    return db.$transaction(async (tx) => {
      await lockProfile(tx, userId);
      if (await tx.deletedUser.findUnique({ where: { id: userId }, select: { id: true } })) return gone;
      return fn(tx);
    });
  }
```

Dentro do objeto devolvido por `createBillingRepository`:

```ts
    /** M7: plano e ciclo de agora e o que entra na renovação. Só na assinatura do cartão que ainda é a da conta. */
    async applyChange(
      userId: string,
      providerRef: string,
      data: { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null },
    ): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (
            await tx.subscription.updateMany({
              where: { userId, providerRef, canceledAt: null },
              data: { plan: data.plan, billingCycle: data.cycle, pendingPlan: data.pendingPlan, pendingCycle: data.pendingCycle },
            })
          ).count === 1,
        false,
      );
    },
    /** M6 e M8: cancelada; o acesso segue até o fim do período (a rotina diária expira depois). */
    async markCanceled(userId: string, providerRef: string, now: Date): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null } })).count === 1,
        false,
      );
    },
    async setCard(userId: string, providerRef: string, cardLast4: string | null): Promise<boolean> {
      return locked(userId, async (tx) => (await tx.subscription.updateMany({ where: { userId, providerRef }, data: { cardLast4 } })).count === 1, false);
    },
```

- [ ] **Step 4: Serviço**

Em `billing.service.ts`, acrescente ao import do shared `CYCLE_MONTHS, PLAN_PRICES_CENTS, type BillingCycle, type CardInput, type ChangePlanInput, type PaidPlan` e ao import do cliente `isCanceledStatus`. Antes do `return {` do serviço:

```ts
  /** A assinatura do cartão em vigor, ou 409. */
  async function liveCard(claims: AuthClaims): Promise<SubscriptionState & { providerRef: string }> {
    const sub = await current(claims);
    if (!cardLive(sub)) throw new ConflictError('Sua conta não tem uma assinatura no cartão em vigor.');
    return sub as SubscriptionState & { providerRef: string };
  }

  /** Cancela no Mercado Pago; se ele recusar porque já estava cancelada, também vale. Lança o erro traduzido. */
  async function cancelRemote(mp: MercadoPagoClient, preapprovalId: string, refusedMessage: string): Promise<void> {
    try {
      await mp.updatePreapproval(preapprovalId, { status: 'cancelled' });
    } catch (err) {
      if (err instanceof MercadoPagoError && err.refused) {
        const remote = await mp.getPreapproval(preapprovalId).catch(() => null);
        if (remote && isCanceledStatus(remote.status)) return;
      }
      throw translate(err, refusedMessage);
    }
  }
```

E dentro do objeto devolvido:

```ts
    /**
     * M7: upgrade Essencial → Pro vale na hora; downgrade e troca de ciclo entram na renovação. O valor (e a
     * frequência) da assinatura no Mercado Pago muda já, e por isso vale a partir da próxima cobrança. No teste, tudo
     * vale na hora.
     */
    async change(claims: AuthClaims, input: ChangePlanInput): Promise<void> {
      const mp = client();
      const sub = await liveCard(claims);
      const nowPlan: PaidPlan = sub.plan ?? 'essential';
      const nowCycle: BillingCycle = sub.billingCycle ?? 'monthly';
      const target = { plan: sub.pendingPlan ?? nowPlan, cycle: sub.pendingCycle ?? nowCycle };
      if (target.plan === input.plan && target.cycle === input.cycle) return;
      await callMp(
        () => mp.updatePreapproval(sub.providerRef, { amountCents: PLAN_PRICES_CENTS[input.plan][input.cycle], frequencyMonths: CYCLE_MONTHS[input.cycle] }),
        'Não foi possível mudar o plano agora. Tente de novo em alguns minutos.',
      );
      let data: { plan: PaidPlan; cycle: BillingCycle; pendingPlan: PaidPlan | null; pendingCycle: BillingCycle | null };
      if (sub.status === 'trial') {
        data = { plan: input.plan, cycle: input.cycle, pendingPlan: null, pendingCycle: null };
      } else {
        const plan: PaidPlan = input.plan === 'pro' ? 'pro' : nowPlan;
        data = { plan, cycle: nowCycle, pendingPlan: input.plan === plan ? null : input.plan, pendingCycle: input.cycle === nowCycle ? null : input.cycle };
      }
      if (!(await deps.repo.applyChange(claims.userId, sub.providerRef, data))) throw new ConflictError('Sua assinatura mudou. Recarregue a página.');
    },

    /** M8: cancela no Mercado Pago; o acesso segue até o fim do período. */
    async cancel(claims: AuthClaims): Promise<void> {
      const mp = client();
      const sub = await liveCard(claims);
      await cancelRemote(mp, sub.providerRef, 'Não foi possível cancelar agora. Tente de novo em alguns minutos.');
      await deps.repo.markCanceled(claims.userId, sub.providerRef, deps.clock());
      deps.logger.info({ userId: claims.userId, preapprovalId: sub.providerRef }, 'assinatura cancelada pela pessoa');
    },

    /** M8: troca o cartão da assinatura (token novo de uso único). */
    async card(claims: AuthClaims, input: CardInput): Promise<void> {
      const mp = client();
      const sub = await liveCard(claims);
      await callMp(() => mp.updatePreapproval(sub.providerRef, { cardTokenId: input.cardToken }), REFUSED);
      await deps.repo.setCard(claims.userId, sub.providerRef, input.cardLast4 ?? null);
    },
```

- [ ] **Step 5: Rotas**

Em `billing.routes.ts`, importe `cardSchema, changePlanSchema` e acrescente:

```ts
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
```

- [ ] **Step 6: Ver passar**

Run: `npx vitest run test/billing.test.ts` — Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/billing apps/api/test/billing.test.ts
git commit -m "feat(api): trocar plano (upgrade na hora, o resto na renovação), cancelar e trocar o cartão no Mercado Pago (sub-projeto 25)"
```

---

### Task 7: Excluir a conta cancela a assinatura antes (Review Focus 1)

**Files:**
- Modify: `apps/api/src/modules/profile/profile.service.ts`, `apps/api/src/modules/billing/billing.service.ts`, `apps/api/src/http/container.ts`, `apps/api/test/billing.test.ts`

**Interfaces:**
- Consumes: Tasks 5 e 6 (`cancelRemote`).
- Produces: `service.cancelBeforeDelete(userId: string): Promise<void>` (lança `ServiceUnavailableError` se não conseguir); `createProfileService` com `beforeDelete?: (userId: string) => Promise<void>`.

- [ ] **Step 1: Testes**

No fim de `apps/api/test/billing.test.ts`:

```ts
describe('excluir a conta com a assinatura em vigor (Review Focus 1)', () => {
  beforeEach(resetDb);

  it('DELETE /me cancela a assinatura no Mercado Pago antes de apagar', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'apaga@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await request(app).delete('/api/v1/me').set(user.auth).expect(204);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('Mercado Pago fora do ar: nada é apagado e a pessoa recebe "tente de novo"', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'naoapaga@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    mp.goDown();
    await request(app).delete('/api/v1/me').set(user.auth).expect(503);
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).not.toBeNull();
  });

  it('a rotina diária também cancela antes de apagar', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'rotina@fincontrol.dev');
    await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: new Date(FIXED_NOW.getTime() - 31 * DAY_MS) } });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(mp.preapprovals.get('pre_1')!.status).toBe('cancelled');
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('sem assinatura no cartão, a exclusão nem chama o Mercado Pago', async () => {
    const { app, mp } = setup();
    const user = await freshUser(app, 'semassinatura@fincontrol.dev');
    await request(app).delete('/api/v1/me').set(user.auth).expect(204);
    expect(mp.calls).toHaveLength(0);
  });
});
```

(A conta da rotina está `expired` com `paymentMethod: 'card'` e `canceledAt` nulo: é o caso de um aviso de cancelamento que nunca chegou.)

Run: `npx vitest run test/billing.test.ts -t "excluir a conta"` — Expected: FAIL (a assinatura continua `authorized`).

- [ ] **Step 2: Serviço**

Em `billing.service.ts`, dentro do objeto devolvido:

```ts
    /**
     * Antes de apagar a conta (pela pessoa ou pela rotina): uma assinatura do cartão que não foi cancelada é cancelada
     * no Mercado Pago, para nenhuma conta apagada continuar sendo cobrada. Sem conseguir, lança 503 e nada é apagado.
     */
    async cancelBeforeDelete(userId: string): Promise<void> {
      const sub = await deps.repo.find(userId);
      if (!sub || sub.paymentMethod !== 'card' || !sub.providerRef || sub.canceledAt) return;
      try {
        await cancelRemote(client(), sub.providerRef, UNAVAILABLE);
      } catch {
        deps.logger.error({ userId, preapprovalId: sub.providerRef }, 'não foi possível cancelar a assinatura antes de apagar a conta');
        throw new ServiceUnavailableError('Não foi possível cancelar sua assinatura agora, então nada foi apagado. Tente de novo em alguns minutos.');
      }
      deps.logger.info({ userId, preapprovalId: sub.providerRef }, 'assinatura cancelada antes de apagar a conta');
    },
```

- [ ] **Step 3: Perfil**

Em `apps/api/src/modules/profile/profile.service.ts`, acrescente ao tipo das deps de `createProfileService`:

```ts
  /** Sub-projeto 25: cancela a assinatura no Mercado Pago antes de apagar (lança se não conseguir). */
  beforeDelete?: (userId: string) => Promise<void>;
```

No começo de `deleteAccount`:

```ts
      await deps.beforeDelete?.(userId);
```

Em `deleteAccountAuthFirstIf`, logo depois de `if (!(await deps.repo.markDeletedIf(userId, stillDue))) return false;`:

```ts
      // Depois da marca (a conta já não volta) e antes do Auth: se falhar, a rotina tenta de novo no dia seguinte.
      await deps.beforeDelete?.(userId);
```

Em `apps/api/src/http/container.ts`:

```ts
  const profile = createProfileService({
    repo: createProfileRepository(deps.db), provisioner, authAdmin: deps.authAdmin,
    beforeDelete: (userId) => billing.cancelBeforeDelete(userId),
  });
```

(O `billing` já é criado antes do `profile` desde a Task 5.)

- [ ] **Step 4: Ver passar**

Run: `npx vitest run test/billing.test.ts` e `npm test -w @fincontrol/api` (raiz) — Expected: PASS. Os testes de exclusão do SP24 continuam passando: sem assinatura no cartão, nada é chamado.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src apps/api/test/billing.test.ts
git commit -m "feat(api): excluir a conta cancela antes a assinatura no Mercado Pago, e nada é apagado se ele não responder (sub-projeto 25)"
```

---

### Task 8: Avisos do Mercado Pago (`POST /billing/webhook`, M9; critérios 2, 3 e 4)

**Files:**
- Modify: `apps/api/src/modules/billing/billing.repository.ts`, `billing.service.ts`, `billing.routes.ts`, `apps/api/src/http/app.ts`
- Create: `apps/api/test/billing-webhook.test.ts`

**Interfaces:**
- Consumes: Tasks 3 e 5; `planFromPrice`, `addMonthsUtc`.
- Produces: `repo.beginEvent(id, type, resourceId, now): Promise<boolean>` (falso se já processado), `repo.finishEvent(id, now)`, `repo.activateFromCharge(userId, providerRef, { plan, cycle, periodEnd }): Promise<boolean>`, `repo.markCanceledByProvider(userId, providerRef, now): Promise<boolean>`, `repo.applyPix(userId, orderId, plan, now): Promise<'applied' | 'duplicate' | 'gone'>`; `service.notify(input): Promise<'processed' | 'duplicate' | 'ignored'>`; `webhookHandler(service): RequestHandler`.

Regras (do item 3 da documentação e da M9):
- O `data.id` vem da **query** (`?data.id=...&type=...`), que é o que o `x-signature` assina; o `type` vem da query ou do corpo; o `id` do evento vem do corpo (só serve para não processar duas vezes).
- `subscription_preapproval` → `GET /preapproval/{id}`: cancelada ou pausada → `canceled_at` (acesso até o fim do período, M6).
- `subscription_authorized_payment` → `GET /authorized_payments/{id}`. Só `payment.status === 'approved'` muda algo: `GET /preapproval/{preapproval_id}`, e a conta vira `active` com plano e ciclo **tirados do valor e da frequência da assinatura** (`planFromPrice`: é assim que o downgrade e a troca de ciclo agendados entram na renovação) e `current_period_end` = `next_payment_date` (nunca para trás). Recusada: nada muda (M6).
- `order` → `GET /v1/orders/{id}`. Só com `status === 'processed'`, `external_reference` = `pix:<id da conta>:<plano>` e valor igual ao preço anual: `active`, anual, +12 meses a partir do fim do período atual (ou de agora), uma vez por order.
- `payment` e outros tipos: 200 e nada.
- Recurso de outra conta, de outra assinatura ou com valor estranho: 200, nada muda, log com os ids (Review Focus 3).
- Mercado Pago fora do ar: 500, e o evento fica sem `processed_at` (Review Focus 5).

- [ ] **Step 1: Testes**

`apps/api/test/billing-webhook.test.ts`:

```ts
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { fakeMercadoPago, signWebhook, WEBHOOK_SECRET } from './helpers/fakes';

const config = { ...loadConfig(), BILLING_ENFORCED: true, MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: WEBHOOK_SECRET };
const row = (userId: string) => testDb.subscription.findUnique({ where: { userId } });
const card = { plan: 'pro', cycle: 'monthly', cardToken: 'tok', cardLast4: '4242' };
type App = ReturnType<typeof buildTestApp>['app'];

function setup() {
  const mp = fakeMercadoPago();
  const { app } = buildTestApp({ config, mercadoPago: mp.client });
  /** Um aviso como o Mercado Pago manda: data.id e type na query, assinado; o corpo só tem o id do evento. */
  const notify = (type: string, dataId: string, eventId: string, headers = signWebhook(dataId, { now: FIXED_NOW })) =>
    request(app)
      .post(`/api/v1/billing/webhook?data.id=${encodeURIComponent(dataId)}&type=${type}`)
      .set(headers)
      .send({ id: eventId, type, action: 'updated', data: { id: dataId } });
  return { app, mp, notify };
}

async function subscribed(app: App, email: string) {
  const user = await newUser({ email });
  await request(app).get('/api/v1/me').set(user.auth).expect(200);
  await request(app).post('/api/v1/billing/subscribe').set(user.auth).send(card).expect(200);
  return user;
}

describe('webhook do Mercado Pago (sub-projeto 25, critério 3)', () => {
  beforeEach(resetDb);

  it('assinatura inválida: 401 e nada muda; não precisa de login', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'forjado@fincontrol.dev');
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1', signWebhook('900', { now: FIXED_NOW, secret: 'segredo-errado-123456' })).expect(401);
    await notify('subscription_authorized_payment', '900', 'ev1', signWebhook('901', { now: FIXED_NOW })).expect(401);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
    expect(mp.calls.filter((c) => c.op === 'getAuthorizedPayment')).toHaveLength(0);
  });

  it('cobrança aprovada: active com o período novo, lido no Mercado Pago (critério 4)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'aprovada@fincontrol.dev');
    const next = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = next;
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: next, trialEndsAt: null, paymentMethod: 'card' });
  });

  it('o mesmo evento duas vezes: processado uma vez (critério 3)', async () => {
    const { app, mp, notify } = setup();
    await subscribed(app, 'repetido@fincontrol.dev');
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.authorized.set('900', { id: '900', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    await notify('subscription_authorized_payment', '900', 'ev1').expect(200);
    expect(mp.calls.filter((c) => c.op === 'getAuthorizedPayment')).toHaveLength(1);
    expect(await testDb.billingEvent.findUnique({ where: { id: 'ev1' } })).toMatchObject({ type: 'subscription_authorized_payment', resourceId: '900', processedAt: FIXED_NOW });
  });

  it('cobrança recusada: nada muda, e o acesso segue até o fim do período (M6)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'recusada@fincontrol.dev');
    mp.authorized.set('901', { id: '901', preapprovalId: 'pre_1', status: 'recycling', paymentStatus: 'rejected' });
    await notify('subscription_authorized_payment', '901', 'ev2').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
  });

  it('downgrade agendado entra na renovação: o plano sai do valor da assinatura (critério 5)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'renova@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() + DAY_MS) } });
    await request(app).post('/api/v1/billing/change').set(user.auth).send({ plan: 'essential', cycle: 'yearly' }).expect(200);
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 365 * DAY_MS);
    mp.authorized.set('902', { id: '902', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '902', 'ev3').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active', plan: 'essential', billingCycle: 'yearly', pendingPlan: null, pendingCycle: null });
  });

  it('assinatura cancelada pelo Mercado Pago: canceled_at, e a rotina expira no fim do período (critério 4)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'desistiu@fincontrol.dev');
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'active', trialEndsAt: null, currentPeriodEnd: new Date(FIXED_NOW.getTime() - 1) } });
    mp.preapprovals.get('pre_1')!.status = 'cancelled';
    await notify('subscription_preapproval', 'pre_1', 'ev4').expect(200);
    expect(await row(user.id)).toMatchObject({ canceledAt: FIXED_NOW });
    await request(app).get('/api/v1/internal/cron/subscriptions').set({ Authorization: `Bearer ${config.CRON_SECRET}` }).expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'expired' });
  });

  it('cobrança de outra assinatura da mesma conta: 200 e nada muda (Review Focus 3)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'alheio@fincontrol.dev');
    mp.preapprovals.set('pre_x', { id: 'pre_x', status: 'authorized', externalReference: user.id, nextPaymentDate: new Date(FIXED_NOW.getTime() + 400 * DAY_MS), amountCents: 1999, frequencyMonths: 1 });
    mp.authorized.set('903', { id: '903', preapprovalId: 'pre_x', status: 'processed', paymentStatus: 'approved' });
    await notify('subscription_authorized_payment', '903', 'ev5').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'trial' });
  });

  it('Mercado Pago fora do ar no meio do aviso: 500, e o reenvio processa (Review Focus 5)', async () => {
    const { app, mp, notify } = setup();
    const user = await subscribed(app, 'reenvio@fincontrol.dev');
    mp.preapprovals.get('pre_1')!.nextPaymentDate = new Date(FIXED_NOW.getTime() + 37 * DAY_MS);
    mp.authorized.set('904', { id: '904', preapprovalId: 'pre_1', status: 'processed', paymentStatus: 'approved' });
    mp.goDown();
    await notify('subscription_authorized_payment', '904', 'ev6').expect(500);
    expect(await testDb.billingEvent.findUnique({ where: { id: 'ev6' } })).toMatchObject({ processedAt: null });
    await notify('subscription_authorized_payment', '904', 'ev6').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'active' });
  });

  it('tipos que não tratamos (payment) e ids estranhos: 200 sem chamar o Mercado Pago', async () => {
    const { mp, notify } = setup();
    await notify('payment', '123', 'ev7').expect(200);
    await notify('subscription_preapproval', '../x', 'ev8', signWebhook('../x', { now: FIXED_NOW })).expect(200);
    expect(mp.calls).toHaveLength(0);
  });

  it('sem o segredo configurado: 503', async () => {
    const mp = fakeMercadoPago();
    const { app } = buildTestApp({ config: { ...config, MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined }, mercadoPago: mp.client });
    await request(app).post('/api/v1/billing/webhook?data.id=1&type=order').set(signWebhook('1', { now: FIXED_NOW })).send({}).expect(503);
  });
});

describe('Pix anual pelo aviso da order (critério 2, Review Focus 2)', () => {
  beforeEach(resetDb);

  async function pixUser(app: App, email: string) {
    const user = await newUser({ email });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const res = await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200);
    return { user, orderId: res.body.orderId as string };
  }

  it('order paga: active anual com +12 meses; o aviso repetido não muda nada', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixpago@fincontrol.dev');
    mp.orders.get(orderId)!.status = 'processed';
    await notify('order', orderId, 'ev10').expect(200);
    const after = { status: 'active', plan: 'pro', billingCycle: 'yearly', paymentMethod: 'pix', providerRef: orderId, currentPeriodEnd: new Date('2027-11-11T15:00:00Z') };
    expect(await row(user.id)).toMatchObject(after);
    await notify('order', orderId, 'ev10').expect(200);
    await notify('order', orderId, 'ev11', signWebhook(orderId, { now: FIXED_NOW, requestId: 'outro' })).expect(200);
    expect(await row(user.id)).toMatchObject(after);
  });

  it('duas orders pagas somam dois anos', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'doispix@fincontrol.dev');
    const second = (await request(app).post('/api/v1/billing/pix').set(user.auth).send({ plan: 'pro' }).expect(200)).body.orderId as string;
    for (const id of [orderId, second]) mp.orders.get(id)!.status = 'processed';
    await notify('order', orderId, 'ev12').expect(200);
    // A segunda vem depois que a conta já está `active`: pede pelo fim do período, não pelo `incomplete`.
    await notify('order', second, 'ev13').expect(200);
    expect(await row(user.id)).toMatchObject({ currentPeriodEnd: new Date('2028-11-11T15:00:00Z') });
  });

  it('order ainda não paga, com valor errado ou de outra conta: nada muda', async () => {
    const { app, mp, notify } = setup();
    const { user, orderId } = await pixUser(app, 'pixnao@fincontrol.dev');
    await notify('order', orderId, 'ev14').expect(200);
    mp.orders.get(orderId)!.status = 'processed';
    mp.orders.get(orderId)!.totalCents = 100;
    await notify('order', orderId, 'ev15').expect(200);
    mp.orders.get(orderId)!.totalCents = 19990;
    mp.orders.get(orderId)!.externalReference = 'pix:00000000-0000-0000-0000-000000000000:pro';
    await notify('order', orderId, 'ev16').expect(200);
    expect(await row(user.id)).toMatchObject({ status: 'incomplete' });
  });
});
```

(O segundo Pix do teste "duas orders" é gerado com a conta ainda `incomplete`; o `pix` só recusa assinatura no cartão em vigor e cortesia, então passa.)

- [ ] **Step 2: Ver falhar**

Run: `npx vitest run test/billing-webhook.test.ts` — Expected: FAIL (401 do `requireAuth` em vez do processamento).

- [ ] **Step 3: Repositório**

Em `billing.repository.ts`, importe `addMonthsUtc` de `../../domain/plans` e acrescente ao objeto:

```ts
    /** M9: registra o aviso. Falso se ele já foi processado; um que falhou antes é processado de novo. */
    async beginEvent(id: string, type: string, resourceId: string, now: Date): Promise<boolean> {
      await db.billingEvent.createMany({ data: [{ id, type, resourceId, receivedAt: now }], skipDuplicates: true });
      const event = await db.billingEvent.findUnique({ where: { id }, select: { processedAt: true } });
      return event?.processedAt === null;
    },
    async finishEvent(id: string, now: Date): Promise<void> {
      await db.billingEvent.update({ where: { id }, data: { processedAt: now } });
    },
    /**
     * Cobrança do cartão aprovada: `active` com o plano e o ciclo da assinatura no Mercado Pago (o que estava agendado
     * entra aqui) e o período até a próxima cobrança, nunca para trás. Só a assinatura que é a da conta.
     */
    async activateFromCharge(userId: string, providerRef: string, data: { plan: PaidPlan; cycle: BillingCycle; periodEnd: Date }): Promise<boolean> {
      return locked(
        userId,
        async (tx) => {
          const sub = await tx.subscription.findFirst({ where: { userId, providerRef }, select: { currentPeriodEnd: true } });
          if (!sub) return false;
          const end = sub.currentPeriodEnd && sub.currentPeriodEnd > data.periodEnd ? sub.currentPeriodEnd : data.periodEnd;
          await tx.subscription.update({
            where: { userId },
            data: {
              status: 'active', plan: data.plan, billingCycle: data.cycle, pendingPlan: null, pendingCycle: null,
              currentPeriodEnd: end, trialEndsAt: null, expiredAt: null, paymentMethod: 'card',
            },
          });
          return true;
        },
        false,
      );
    },
    async markCanceledByProvider(userId: string, providerRef: string, now: Date): Promise<boolean> {
      return locked(
        userId,
        async (tx) =>
          (await tx.subscription.updateMany({ where: { userId, providerRef, canceledAt: null }, data: { canceledAt: now, pendingPlan: null, pendingCycle: null } })).count === 1,
        false,
      );
    },
    /** Pix anual pago (M4): +12 meses a partir do fim do período em vigor (ou de agora), uma vez por order. */
    async applyPix(userId: string, orderId: string, plan: PaidPlan, now: Date): Promise<'applied' | 'duplicate' | 'gone'> {
      return locked<'applied' | 'duplicate' | 'gone'>(
        userId,
        async (tx) => {
          const sub = await tx.subscription.findUnique({ where: { userId }, select: { status: true, currentPeriodEnd: true } });
          if (!sub) return 'gone';
          const first = await tx.billingEvent.createMany({
            data: [{ id: `pix-applied:${orderId}`, type: 'pix_applied', resourceId: orderId, receivedAt: now, processedAt: now }],
            skipDuplicates: true,
          });
          if (first.count === 0) return 'duplicate';
          const base = sub.status === 'active' && sub.currentPeriodEnd && sub.currentPeriodEnd > now ? sub.currentPeriodEnd : now;
          await tx.subscription.update({
            where: { userId },
            data: {
              status: 'active', plan, billingCycle: 'yearly', currentPeriodEnd: addMonthsUtc(base, 12), trialEndsAt: null, expiredAt: null,
              provider: 'mercadopago', providerRef: orderId, paymentMethod: 'pix', cardLast4: null, canceledAt: null, pendingPlan: null, pendingCycle: null,
            },
          });
          return 'applied';
        },
        'gone',
      );
    },
```

- [ ] **Step 4: Serviço**

Em `billing.service.ts`, importe `planFromPrice` do shared, `addMonthsUtc` do domínio, `UnauthorizedError` dos erros e `verifyMercadoPagoSignature` de `../../infra/mercadopago-signature`. Antes do `return {`:

```ts
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SAFE_ID = /^[\w-]{1,64}$/;
  const PIX_REF = /^pix:([0-9a-f-]{36}):(essential|pro)$/i;

  async function onPreapproval(id: string): Promise<void> {
    const pre = await client().getPreapproval(id);
    const userId = pre.externalReference;
    if (!userId || !UUID.test(userId)) {
      deps.logger.warn({ preapprovalId: id }, 'aviso de assinatura sem conta');
      return;
    }
    if (isCanceledStatus(pre.status) || pre.status === 'paused') {
      const done = await deps.repo.markCanceledByProvider(userId, pre.id, deps.clock());
      deps.logger.info({ userId, preapprovalId: pre.id, status: pre.status, done }, 'assinatura encerrada pelo Mercado Pago');
    }
  }

  async function onAuthorizedPayment(id: string): Promise<void> {
    const mp = client();
    const charge = await mp.getAuthorizedPayment(id);
    if (charge.paymentStatus !== 'approved' || !charge.preapprovalId) {
      // M6: recusada, o Mercado Pago tenta de novo; o acesso segue até o fim do período.
      deps.logger.info({ chargeId: id, status: charge.status, paymentStatus: charge.paymentStatus }, 'cobrança da assinatura não aprovada');
      return;
    }
    const pre = await mp.getPreapproval(charge.preapprovalId);
    const userId = pre.externalReference;
    const chosen = planFromPrice(pre.amountCents, pre.frequencyMonths);
    if (!userId || !UUID.test(userId) || !chosen) {
      deps.logger.error({ chargeId: id, preapprovalId: pre.id }, 'cobrança aprovada que não bate com nenhuma conta ou preço');
      return;
    }
    const periodEnd = pre.nextPaymentDate ?? addMonthsUtc(deps.clock(), pre.frequencyMonths ?? 1);
    const done = await deps.repo.activateFromCharge(userId, pre.id, { ...chosen, periodEnd });
    if (!done) deps.logger.warn({ userId, preapprovalId: pre.id }, 'cobrança aprovada de uma assinatura que não é a da conta');
  }

  async function onOrder(id: string): Promise<void> {
    const order = await client().getOrder(id);
    if (order.status !== 'processed') {
      deps.logger.info({ orderId: id, status: order.status }, 'Pix ainda não pago');
      return;
    }
    const match = PIX_REF.exec(order.externalReference ?? '');
    const plan = match?.[2]?.toLowerCase() as PaidPlan | undefined;
    if (!match || !plan || order.totalCents !== PLAN_PRICES_CENTS[plan].yearly) {
      deps.logger.error({ orderId: id }, 'Pix pago que não bate com nenhuma conta ou preço');
      return;
    }
    const result = await deps.repo.applyPix(match[1]!.toLowerCase(), order.id, plan, deps.clock());
    if (result === 'gone') deps.logger.error({ orderId: id }, 'Pix pago de uma conta apagada: estornar pelo painel do Mercado Pago');
    else deps.logger.info({ orderId: id, result }, 'Pix anual aplicado');
  }

  const HANDLERS: Record<string, (id: string) => Promise<void>> = {
    subscription_preapproval: onPreapproval,
    subscription_authorized_payment: onAuthorizedPayment,
    order: onOrder,
  };
```

E dentro do objeto devolvido:

```ts
    /**
     * M9: aviso do Mercado Pago. Confere o x-signature, ignora o que não tratamos, processa cada evento uma vez e
     * sempre busca o recurso no Mercado Pago. Lança (500) se o Mercado Pago falhar: o evento fica para o reenvio.
     */
    async notify(input: { xSignature?: string; xRequestId?: string; dataId?: string; type?: string; eventId?: string }): Promise<'processed' | 'duplicate' | 'ignored'> {
      if (!deps.webhookSecret || !deps.mp) throw new ServiceUnavailableError(UNAVAILABLE);
      const now = deps.clock();
      if (!verifyMercadoPagoSignature({ xSignature: input.xSignature, xRequestId: input.xRequestId, dataId: input.dataId, secret: deps.webhookSecret, now })) {
        throw new UnauthorizedError();
      }
      const type = input.type;
      const handler = type ? HANDLERS[type] : undefined;
      if (!type || !handler || !input.dataId || !SAFE_ID.test(input.dataId)) return 'ignored';
      const eventId = input.eventId && SAFE_ID.test(input.eventId) ? input.eventId : `${type}:${input.dataId}:${input.xRequestId ?? ''}`;
      if (!(await deps.repo.beginEvent(eventId, type, input.dataId, now))) return 'duplicate';
      await handler(input.dataId);
      await deps.repo.finishEvent(eventId, now);
      return 'processed';
    },
```

(Os handlers chamam o Mercado Pago sem o `callMp` de propósito: a falha precisa virar 500, para ele reenviar, e não 422/503.)

- [ ] **Step 5: Rota fora do `requireAuth` e do rate limit**

Em `billing.routes.ts`:

```ts
import type { RequestHandler } from 'express';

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
```

Em `apps/api/src/http/app.ts`, `import { webhookHandler } from '../modules/billing/billing.routes';` e, **depois** do `app.use(express.json(...))` e **antes** do `app.use(rateLimit(...))` (os avisos vêm de poucos IPs do Mercado Pago e não podem cair no limite):

```ts
  // Sub-projeto 25 (M9): avisos do Mercado Pago, sem login e sem o rate limit; o x-signature é a autenticação.
  app.post('/api/v1/billing/webhook', webhookHandler(container.billing));
```

(O Express 5 usa o parser de query `simple`, que guarda `data.id` como a chave literal `'data.id'`. O teste do passo 1 cobre isso.)

- [ ] **Step 6: Ver passar**

Run: `npx vitest run test/billing-webhook.test.ts` e `npm test -w @fincontrol/api` (raiz) — Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src apps/api/test/billing-webhook.test.ts
git commit -m "feat(api): avisos do Mercado Pago com x-signature, uma vez por evento e sempre lendo o recurso na fonte (sub-projeto 25)"
```

---

### Task 9: Resumo da assinatura com a cobrança (`billing` no `GET /me/subscription`)

**Files:**
- Modify: `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/api/src/http/container.ts`, `apps/api/test/subscriptions.test.ts`, `apps/api/test/billing.test.ts`

**Interfaces:**
- Consumes: Tasks 2 e 4; `container.mercadoPago` (Task 5).
- Produces: `SubscriptionsServiceDeps.billingAvailable?: boolean`; `summary` preenche `billing: BillingDTO | null`.

- [ ] **Step 1: Testes**

Em `apps/api/test/subscriptions.test.ts`, no `describe('GET /me/subscription')`:

```ts
  it('mostra a cobrança: cartão, final, próxima cobrança e o que está agendado (sub-projeto 25)', async () => {
    const user = await newUser({ email: 'cobranca@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const end = new Date(FIXED_NOW.getTime() + 20 * DAY_MS);
    await testDb.subscription.update({
      where: { userId: user.id },
      data: { status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: end, paymentMethod: 'card', providerRef: 'pre_1', cardLast4: '4242', pendingPlan: 'essential' },
    });
    const res = await request(app).get('/api/v1/me/subscription').set(user.auth).expect(200);
    expect(res.body.billing).toEqual({
      available: false, paymentMethod: 'card', paidPlan: 'pro', currentPeriodEnd: end.toISOString(), cardLast4: '4242',
      pendingPlan: 'essential', pendingCycle: null, canceledAt: null, pixRenewalDue: false,
    });
  });

  it('Pix anual a 7 dias do fim acende a faixa; a 8 dias, não (M4)', async () => {
    const user = await newUser({ email: 'pixfaixa@fincontrol.dev' });
    await request(app).get('/api/v1/me').set(user.auth).expect(200);
    const set = (days: number) =>
      testDb.subscription.update({
        where: { userId: user.id },
        data: { status: 'active', plan: 'pro', billingCycle: 'yearly', paymentMethod: 'pix', currentPeriodEnd: new Date(FIXED_NOW.getTime() + days * DAY_MS) },
      });
    await set(7);
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth)).body.billing.pixRenewalDue).toBe(true);
    await set(8);
    expect((await request(app).get('/api/v1/me/subscription').set(user.auth)).body.billing.pixRenewalDue).toBe(false);
  });

  it('a demo não tem cobrança', async () => {
    const visitor = await newUser({ isAnonymous: true });
    expect((await request(app).get('/api/v1/me/subscription').set(visitor.auth)).body.billing).toBeNull();
  });
```

Os testes do arquivo que usam `toEqual` no resumo inteiro (desde a Task 2 com `billing: null`) passam a esperar, numa conta sem cobrança:

```ts
      billing: { available: false, paymentMethod: null, paidPlan: null, currentPeriodEnd: null, cardLast4: null, pendingPlan: null, pendingCycle: null, canceledAt: null, pixRenewalDue: false },
```

Em `apps/api/test/billing.test.ts`, no teste `'cancelar mantém o acesso até o fim do período (critério 6)'`, troque a primeira linha do `request` por:

```ts
    const res = await request(app).post('/api/v1/billing/cancel').set(user.auth).expect(200);
    expect(res.body).toMatchObject({ plan: 'pro', billing: { available: true, canceledAt: FIXED_NOW.toISOString() } });
```

- [ ] **Step 2: Ver falhar**

Run: `npx vitest run test/subscriptions.test.ts test/billing.test.ts` — Expected: FAIL (`billing` é `null`).

- [ ] **Step 3: Implementar**

Em `subscriptions.service.ts`, importe `PIX_RENEWAL_NOTICE_DAYS` do domínio e `type BillingDTO` do shared, e acrescente a `SubscriptionsServiceDeps`:

```ts
  /** Sub-projeto 25: o Mercado Pago está configurado. */
  billingAvailable?: boolean;
```

Antes do `return {` do serviço:

```ts
  function billingOf(sub: SubscriptionState, now: Date): BillingDTO {
    const end = sub.currentPeriodEnd;
    const pixRenewalDue =
      sub.paymentMethod === 'pix' && sub.status === 'active' && end !== null && end > now && end.getTime() - now.getTime() <= PIX_RENEWAL_NOTICE_DAYS * DAY_MS;
    return {
      available: deps.billingAvailable ?? false,
      paymentMethod: sub.paymentMethod ?? null,
      paidPlan: sub.status === 'courtesy' ? null : sub.plan,
      currentPeriodEnd: end?.toISOString() ?? null,
      cardLast4: sub.cardLast4 ?? null,
      pendingPlan: sub.pendingPlan ?? null,
      pendingCycle: sub.pendingCycle ?? null,
      canceledAt: sub.canceledAt?.toISOString() ?? null,
      pixRenewalDue,
    };
  }
```

No `summary`, troque `billing: null,` por:

```ts
        billing: sub ? billingOf(sub, now) : null,
```

Em `container.ts`, no `createSubscriptionsService`, acrescente `billingAvailable: mercadoPago !== null,` (o `mercadoPago` é criado no começo do `buildContainer` desde a Task 5).

- [ ] **Step 4: Ver passar**

Run: `npx vitest run test/subscriptions.test.ts test/billing.test.ts` e `npm test -w @fincontrol/api` (raiz) — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src apps/api/test
git commit -m "feat(api): resumo da assinatura com a forma de pagamento, o final do cartão, o que está agendado e a faixa do Pix (sub-projeto 25)"
```

---

### Task 10: Web — "Escolha seu plano" com o cartão e o Pix (M2, M4, M5)

**Files:**
- Modify: `apps/web/package.json`, `apps/web/.env.example`, `apps/web/src/features/subscription/api.ts`, `apps/web/src/features/subscription/plans-page.tsx`, `apps/web/src/app/app-shell.tsx`, `apps/web/src/features/subscription/subscription.test.tsx`
- Create: `apps/web/src/lib/mercadopago.ts`, `apps/web/src/features/subscription/billing-api.ts`, `apps/web/src/features/subscription/card-form.tsx`, `apps/web/src/features/subscription/pix-charge.tsx`, `apps/web/src/features/subscription/checkout.tsx`, `apps/web/src/features/subscription/checkout.test.tsx`

**Interfaces:**
- Consumes: `SubscriptionDTO.billing`, `PixChargeDTO`, `PLAN_PRICES_CENTS` (Task 2); as rotas das Tasks 5 e 6.
- Produces: `mpPublicKey(): string | null`, `ensureMercadoPago(): boolean`; `useSubscription(opts?: { refetchInterval?: number | false })`; `useSubscribe()`, `usePix()`, `useChangePlan()`, `useCancelSubscription()`, `useChangeCard()`; `<CardForm amountCents onToken(token: string, last4: string | null): Promise<void> />`; `<PixCharge plan onPaid() />`; `<Checkout plan cycle onDone() />`; `<CycleSwitch value onChange />`; `PlansPage` com `fullScreen?: boolean`.

- [x] **Step 1: Dependência e variável**

Run (raiz): `npm install @mercadopago/sdk-react@1.2.0 -w @fincontrol/web`

Em `apps/web/.env.example`, no fim:

```
# Sub-projeto 25: Public Key de TESTE do Mercado Pago (Bricks). Sem ela, a tela de planos mostra "pagamento indisponível".
VITE_MP_PUBLIC_KEY=
```

`apps/web/src/lib/mercadopago.ts`:

```ts
import { initMercadoPago } from '@mercadopago/sdk-react';

// Lida sozinha (e não pelo `checkEnv`): é opcional, e só ela entra no bundle (auditoria final).
const PUBLIC_KEY = import.meta.env.VITE_MP_PUBLIC_KEY as string | undefined;
let started = false;

export const mpPublicKey = (): string | null => (PUBLIC_KEY && PUBLIC_KEY.trim() !== '' ? PUBLIC_KEY.trim() : null);

/** Liga o SDK do Mercado Pago uma vez (pt-BR). Falso se a chave não existe. */
export function ensureMercadoPago(): boolean {
  const key = mpPublicKey();
  if (!key) return false;
  if (!started) {
    initMercadoPago(key, { locale: 'pt-BR' });
    started = true;
  }
  return true;
}
```

- [x] **Step 2: Testes**

`apps/web/src/features/subscription/checkout.test.tsx`:

```tsx
import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { ApiError } from '../../lib/api-client';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import PlansPage from './plans-page';

// O Brick de verdade carrega um script do Mercado Pago; aqui, um botão que devolve um token como ele devolveria.
vi.mock('@mercadopago/sdk-react', () => ({
  initMercadoPago: vi.fn(),
  CardPayment: (props: { onSubmit: (f: { token: string }, a: { lastFourDigits: string }) => Promise<void> }) => (
    <button type="button" onClick={() => void props.onSubmit({ token: 'tok_teste' }, { lastFourDigits: '4242' }).catch(() => undefined)}>
      Pagar com o cartão de teste
    </button>
  ),
}));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const BILLING = {
  available: true, paymentMethod: null, paidPlan: null, currentPeriodEnd: null, cardLast4: null, pendingPlan: null, pendingCycle: null, canceledAt: null, pixRenewalDue: false,
};
const INCOMPLETE: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION, status: 'incomplete', plan: 'blocked', enforced: true, deleteAt: '2026-12-11T15:00:00.000Z', daysUntilDelete: 30, billing: BILLING,
};
const TRIAL: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION, status: 'trial', plan: 'pro', enforced: true, trialEndsAt: '2026-11-18T15:00:00.000Z', trialDaysLeft: 7,
  billing: { ...BILLING, paymentMethod: 'card', paidPlan: 'pro', cardLast4: '4242' },
};

describe('Escolha seu plano (sub-projeto 25)', () => {
  it('conta aguardando pagamento vê só a escolha do plano, no lugar do app (M5)', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': INCOMPLETE }) });
    expect(await screen.findByRole('heading', { name: /Escolha seu plano/ })).toBeInTheDocument();
    expect(screen.getByText(/7 dias do Pro grátis/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Principal' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sair' })).toBeInTheDocument();
  });

  it('cartão: manda o token e o final (critério 1)', async () => {
    const subscribe = vi.fn(() => TRIAL);
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/subscribe': subscribe }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Pagar com o cartão de teste' }));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    expect(JSON.stringify(subscribe.mock.calls[0])).toContain('"cardToken":"tok_teste"');
    expect(JSON.stringify(subscribe.mock.calls[0])).toContain('"cardLast4":"4242"');
  });

  it('cartão recusado: a mensagem da API aparece', async () => {
    const refused = () => {
      throw new ApiError(422, 'Regra de negócio violada', 'Cartão recusado. Confira os dados ou use outro cartão.');
    };
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/subscribe': refused }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Pagar com o cartão de teste' }));
    expect(await screen.findByText('Cartão recusado. Confira os dados ou use outro cartão.')).toBeInTheDocument();
  });

  it('Pix só no anual: QR code e "copia e cola", esperando o aviso (M4)', async () => {
    const pix = vi.fn(() => ({ orderId: 'ORD1', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2026-11-11T15:30:00.000Z' }));
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/pix': pix }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Essencial/ }));
    expect(screen.queryByRole('tab', { name: 'Pix' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Anual' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Pix' }));
    await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
    expect(JSON.stringify(pix.mock.calls[0])).toContain('"plan":"essential"');
    expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getByDisplayValue('00020126pix')).toBeInTheDocument();
    expect(screen.getByText(/Esperando o pagamento/)).toBeInTheDocument();
  });

  it('sem o Mercado Pago na API: aviso de pagamento indisponível', async () => {
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': { ...INCOMPLETE, billing: { ...BILLING, available: false } } }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    expect(screen.getByText(/pagamento está indisponível agora/)).toBeInTheDocument();
  });
});
```

Antes de rodar, confira em `apps/web/src/test/fakes.ts` como o `fakeApi` chama um handler (os argumentos que ele passa) e em `components/ui/segmented.tsx` qual papel cada opção expõe (`radio` ou `tab`). Se for diferente, ajuste **só** essas duas coisas no teste (os `JSON.stringify(...mock.calls[0])` já toleram o formato dos argumentos).

Em `subscription.test.tsx`, o teste que espera "A assinatura pelo app chega em breve." sai: a frase não existe mais.

- [x] **Step 3: Ver falhar**

Run (em `apps/web`): `npx vitest run src/features/subscription/checkout.test.tsx` — Expected: FAIL.

- [x] **Step 4: Hooks da cobrança**

Em `apps/web/src/features/subscription/api.ts`, o `useSubscription` passa a aceitar opções:

```ts
export function useSubscription(opts: { refetchInterval?: number | false } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: SUBSCRIPTION_KEY, queryFn: () => api.get<SubscriptionDTO>('/me/subscription'), staleTime: 60_000, refetchInterval: opts.refetchInterval,
  });
}
```

`apps/web/src/features/subscription/billing-api.ts`:

```ts
import type { BillingCycle, CardInput, PaidPlan, PixChargeDTO, SubscribeInput, SubscriptionDTO } from '@fincontrol/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';
import { SUBSCRIPTION_KEY } from './api';

/** As rotas de cobrança devolvem o resumo novo: o cache troca e a tela muda sem recarregar. */
function useBillingMutation<T>(fn: (input: T) => Promise<SubscriptionDTO>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (sub) => qc.setQueryData(SUBSCRIPTION_KEY, sub) });
}

export function useSubscribe() {
  const api = useApi();
  return useBillingMutation((input: SubscribeInput) => api.post<SubscriptionDTO>('/billing/subscribe', input));
}

export function useChangePlan() {
  const api = useApi();
  return useBillingMutation((input: { plan: PaidPlan; cycle: BillingCycle }) => api.post<SubscriptionDTO>('/billing/change', input));
}

export function useCancelSubscription() {
  const api = useApi();
  return useBillingMutation((_: void) => api.post<SubscriptionDTO>('/billing/cancel'));
}

export function useChangeCard() {
  const api = useApi();
  return useBillingMutation((input: CardInput) => api.post<SubscriptionDTO>('/billing/card', input));
}

export function usePix() {
  const api = useApi();
  return useMutation({ mutationFn: (plan: PaidPlan) => api.post<PixChargeDTO>('/billing/pix', { plan }) });
}
```

- [x] **Step 5: Formulário do cartão**

`apps/web/src/features/subscription/card-form.tsx`:

```tsx
import { CardPayment } from '@mercadopago/sdk-react';
import { useState } from 'react';

/**
 * O formulário oficial do Mercado Pago (Card Payment Brick, M2): o número do cartão vai direto ao Mercado Pago, e a
 * API recebe só o token de uso único. Sem parcelas e só crédito (é uma assinatura).
 */
export function CardForm({ amountCents, onToken }: { amountCents: number; onToken: (token: string, last4: string | null) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid gap-3">
      <CardPayment
        initialization={{ amount: amountCents / 100 }}
        customization={{ paymentMethods: { minInstallments: 1, maxInstallments: 1, types: { excluded: ['debit_card', 'prepaid_card'] } } }}
        onSubmit={async (formData: { token: string }, additionalData?: { lastFourDigits?: string }) => {
          setError(null);
          try {
            await onToken(formData.token, additionalData?.lastFourDigits ?? null);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Não foi possível concluir agora. Tente de novo.');
            // Rejeitar devolve o Brick ao estado de edição, para a pessoa corrigir ou trocar o cartão.
            throw err;
          }
        }}
        onError={() => setError('O formulário do cartão não carregou. Recarregue a página e tente de novo.')}
      />
      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
```

(Se `bg-danger-soft`/`text-danger` não existirem nos tokens de `apps/web/src/styles/index.css`, use as classes de erro do `ErrorState` em `components/ui/states.tsx`. Se o tipo do `onSubmit` do `CardPayment` reclamar dos parâmetros, use os tipos que o pacote exporta, sem `any`.)

- [x] **Step 6: Pix**

`apps/web/src/features/subscription/pix-charge.tsx`:

```tsx
import type { PaidPlan, PixChargeDTO } from '@fincontrol/shared';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { formatBRL } from '../../lib/format';
import { useSubscription } from './api';
import { APP_PLANS } from './app-plans';
import { usePix } from './billing-api';

/** M4: Pix do anual. O QR code vem da API; o estado só muda com o aviso, então a tela pergunta a cada 5 s. */
export function PixCharge({ plan, onPaid }: { plan: PaidPlan; onPaid: () => void }) {
  const pix = usePix();
  const [charge, setCharge] = useState<PixChargeDTO | null>(null);
  const sub = useSubscription({ refetchInterval: charge ? 5_000 : false });
  const paid = sub.data?.status === 'active' && sub.data.billing?.paymentMethod === 'pix' && sub.data.billing.paidPlan === plan;

  useEffect(() => {
    if (charge && paid) {
      toast.success('Pagamento recebido. Bem-vindo ao FinControl!');
      onPaid();
    }
  }, [charge, paid, onPaid]);

  const price = APP_PLANS.find((p) => p.id === plan)!.yearlyCents;

  if (!charge) {
    return (
      <div className="grid gap-3">
        <p className="text-sm text-muted">Pagamento único de {formatBRL(price)} por um ano. O Pix não renova sozinho: avisamos 7 dias antes do fim.</p>
        <Button loading={pix.isPending} onClick={() => pix.mutate(plan, { onSuccess: setCharge, onError: (err) => toast.error(err.message) })}>
          Gerar QR code do Pix
        </Button>
      </div>
    );
  }

  return (
    <div className="grid justify-items-center gap-4 text-center">
      <img alt="QR code do Pix" src={`data:image/png;base64,${charge.qrCodeBase64}`} className="h-56 w-56 rounded-[var(--radius-control)] bg-white p-2" />
      <label className="grid w-full gap-1 text-left text-sm font-medium">
        Pix copia e cola
        <div className="flex gap-2">
          <input readOnly value={charge.qrCode} className="min-w-0 flex-1 truncate rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2 text-xs" />
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(charge.qrCode).then(
                () => toast.success('Código copiado.'),
                () => toast.error('Não foi possível copiar.'),
              )
            }
          >
            <Copy aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Copiar
          </Button>
        </div>
      </label>
      <p role="status" className="text-sm font-semibold">
        Esperando o pagamento… O código vale por 30 minutos.
      </p>
    </div>
  );
}
```

- [x] **Step 7: Checkout e tela de planos**

`apps/web/src/features/subscription/checkout.tsx`:

```tsx
import { PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '@fincontrol/shared';
import { useState } from 'react';
import { Segmented } from '../../components/ui/segmented';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { useSubscription } from './api';
import { useSubscribe } from './billing-api';
import { CardForm } from './card-form';
import { PixCharge } from './pix-charge';

type Method = 'card' | 'pix';

/** Pagamento do plano escolhido: cartão (mensal ou anual, M3) ou Pix (só anual, M4). */
export function Checkout({ plan, cycle, onDone }: { plan: PaidPlan; cycle: BillingCycle; onDone: () => void }) {
  const sub = useSubscription();
  const subscribe = useSubscribe();
  const [method, setMethod] = useState<Method>('card');
  const available = sub.data?.billing?.available === true && ensureMercadoPago();
  const showPix = cycle === 'yearly';
  const current: Method = showPix ? method : 'card';

  if (!available) {
    return (
      <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
        O pagamento está indisponível agora. Tente de novo em alguns minutos.
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      {showPix && (
        <div role="tablist" aria-label="Forma de pagamento" className="flex gap-2">
          {(['card', 'pix'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              type="button"
              aria-selected={current === m}
              onClick={() => setMethod(m)}
              className="rounded-full px-4 py-2 text-sm font-semibold aria-selected:bg-brand aria-selected:text-brand-fg"
            >
              {m === 'card' ? 'Cartão' : 'Pix'}
            </button>
          ))}
        </div>
      )}
      {current === 'card' ? (
        <CardForm
          amountCents={PLAN_PRICES_CENTS[plan][cycle]}
          onToken={async (cardToken, last4) => {
            await subscribe.mutateAsync({ plan, cycle, cardToken, ...(last4 ? { cardLast4: last4 } : {}) });
            onDone();
          }}
        />
      ) : (
        <PixCharge plan={plan} onPaid={onDone} />
      )}
    </div>
  );
}

export function CycleSwitch({ value, onChange }: { value: BillingCycle; onChange: (c: BillingCycle) => void }) {
  return (
    <Segmented
      label="Cobrança"
      value={value}
      onChange={onChange}
      options={[
        { value: 'monthly', label: 'Mensal' },
        { value: 'yearly', label: 'Anual' },
      ]}
    />
  );
}
```

Troque `apps/web/src/features/subscription/plans-page.tsx` por:

```tsx
import type { BillingCycle, PaidPlan } from '@fincontrol/shared';
import { Check, LogOut } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Logo } from '../../components/ui/logo';
import { PageHeader } from '../../components/ui/page-header';
import { formatBRL } from '../../lib/format';
import { useAuth } from '../auth/auth-context';
import { useSubscription } from './api';
import { APP_PLANS, yearlyPerMonthCents } from './app-plans';
import { useChangePlan } from './billing-api';
import { Checkout, CycleSwitch } from './checkout';

/**
 * Planos e pagamento (sub-projetos 24 e 25). `fullScreen` = conta aguardando pagamento ou bloqueada: sem o menu do
 * app, com o "Sair". Quem já assina no cartão troca de plano aqui (M7).
 */
export default function PlansPage({ fullScreen = false }: { fullScreen?: boolean }) {
  const { data } = useSubscription();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const change = useChangePlan();
  const [cycle, setCycle] = useState<BillingCycle>(data?.billingCycle ?? 'monthly');
  const [chosen, setChosen] = useState<PaidPlan | null>(null);
  const billing = data?.billing;
  const switching = billing?.paymentMethod === 'card' && !billing.canceledAt && (data?.status === 'trial' || data?.status === 'active');

  function pick(plan: PaidPlan) {
    if (!switching) {
      setChosen(plan);
      return;
    }
    change.mutate(
      { plan, cycle },
      {
        onSuccess: () => {
          toast.success(plan === 'pro' && billing?.paidPlan === 'essential' ? 'Pronto: o Pro já está liberado.' : 'Pronto: a mudança entra na próxima renovação.');
          navigate('/perfil');
        },
        onError: (err) => toast.error(err.message),
      },
    );
  }

  return (
    <div className="grid gap-6">
      {fullScreen && <Logo />}
      <PageHeader light="Escolha seu" bold="plano" />
      {data?.status === 'incomplete' && (
        <p className="text-muted">7 dias do Pro grátis ao cadastrar o cartão. A primeira cobrança é no 8º dia, e você cancela quando quiser.</p>
      )}
      {data?.status === 'trial' && data.trialDaysLeft !== null && (
        <p className="text-muted">Você está no teste do Pro: {data.trialDaysLeft === 1 ? 'falta 1 dia' : `faltam ${data.trialDaysLeft} dias`}.</p>
      )}
      <CycleSwitch value={cycle} onChange={setCycle} />
      <ul className="grid gap-4 md:grid-cols-2">
        {APP_PLANS.map((plan) => (
          <li
            key={plan.id}
            aria-labelledby={`plano-${plan.id}`}
            className={`flex flex-col gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel ${chosen === plan.id ? 'ring-2 ring-brand' : ''}`}
          >
            <h2 id={`plano-${plan.id}`} className="font-display text-xl font-bold">
              {plan.name}
            </h2>
            <p className="tabular text-3xl font-extrabold">
              {formatBRL(cycle === 'monthly' ? plan.monthlyCents : plan.yearlyCents)}{' '}
              <span className="text-sm font-semibold text-muted">{cycle === 'monthly' ? 'por mês' : 'por ano'}</span>
            </p>
            {cycle === 'yearly' && <p className="text-sm text-muted">{formatBRL(yearlyPerMonthCents(plan))} por mês. Cartão ou Pix.</p>}
            <ul className="grid gap-2">
              {plan.features.map((f) => (
                <li key={f} className="flex items-start gap-2 text-sm">
                  <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={2.25} />
                  {f}
                </li>
              ))}
            </ul>
            <Button className="mt-auto" loading={change.isPending && change.variables?.plan === plan.id} onClick={() => pick(plan.id)}>
              {switching ? `Mudar para o ${plan.name}` : `Escolher ${plan.name}`}
            </Button>
          </li>
        ))}
      </ul>
      {chosen && !switching && (
        <section aria-label="Pagamento" className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel">
          <h2 className="font-display text-lg font-bold">Pagamento do {APP_PLANS.find((p) => p.id === chosen)!.name}</h2>
          <Checkout key={`${chosen}-${cycle}`} plan={chosen} cycle={cycle} onDone={() => navigate('/', { replace: true })} />
        </section>
      )}
      {fullScreen && (
        <Button variant="ghost" className="self-center" onClick={() => void signOut()}>
          <LogOut aria-hidden className="h-4 w-4" strokeWidth={1.75} />
          Sair
        </Button>
      )}
    </div>
  );
}
```

- [x] **Step 8: App shell**

Em `apps/web/src/app/app-shell.tsx`, logo antes do `if (subscription?.plan === 'blocked') {`:

```tsx
  if (subscription?.enforced && subscription.status === 'incomplete') {
    // M5: a conta nova escolhe o plano antes de usar o app.
    return (
      <main className="mx-auto w-full max-w-4xl px-5 py-8 md:px-10">
        <Suspense fallback={<ListSkeleton />}>
          <PlansPage fullScreen />
        </Suspense>
      </main>
    );
  }
```

E, no bloco do bloqueado em `/planos`, troque `<PlansPage />` por `<PlansPage fullScreen />` (o "Voltar" continua).

- [x] **Step 9: Ver passar**

Run (em `apps/web`): `npx vitest run src/features/subscription`; depois, na raiz, `npm test -w @fincontrol/web`, `npm run lint` e `npm run typecheck` — Expected: PASS.

- [x] **Step 10: Commit**

```bash
git add apps/web package-lock.json
git commit -m "feat(web): escolha do plano com o cartão no formulário do Mercado Pago e o Pix anual com QR code (sub-projeto 25)"
```

---

### Task 11: Web — Perfil → Assinatura, faixa do Pix, privacidade e CSP

**Files:**
- Create: `apps/web/src/features/subscription/subscription-panel.tsx`, `apps/web/src/features/subscription/pix-renewal-banner.tsx`, `apps/web/src/features/subscription/subscription-panel.test.tsx`
- Modify: `apps/web/src/features/profile/profile-page.tsx`, `apps/web/src/app/app-shell.tsx`, `apps/web/src/features/legal/privacy-page.tsx`, `apps/web/src/features/legal/privacy-page.test.tsx`, `apps/web/vercel.json`

**Interfaces:**
- Consumes: Task 10.
- Produces: `<SubscriptionPanel />`, `<PixRenewalBanner endsAt />`.

- [ ] **Step 1: Testes**

`apps/web/src/features/subscription/subscription-panel.test.tsx`:

```tsx
import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { SubscriptionPanel } from './subscription-panel';

vi.mock('@mercadopago/sdk-react', () => ({ initMercadoPago: vi.fn(), CardPayment: () => <p>formulário do cartão</p> }));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const BILLING = {
  available: true, paymentMethod: 'card' as const, paidPlan: 'pro' as const, currentPeriodEnd: '2026-12-11T15:00:00.000Z', cardLast4: '4242',
  pendingPlan: null, pendingCycle: null, canceledAt: null, pixRenewalDue: false,
};
const ACTIVE: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'active', plan: 'pro', billingCycle: 'monthly', enforced: true, billing: BILLING };

describe('Perfil → Assinatura (sub-projeto 25, M8)', () => {
  it('mostra plano, próxima cobrança e o final do cartão', async () => {
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE }) });
    expect(await screen.findByText('Pro mensal')).toBeInTheDocument();
    expect(screen.getByText(/Próxima cobrança em 11\/12/)).toBeInTheDocument();
    expect(screen.getByText(/final 4242/)).toBeInTheDocument();
  });

  it('cancelar pede confirmação e mostra até quando o acesso vale', async () => {
    const cancel = vi.fn(() => ({ ...ACTIVE, billing: { ...BILLING, canceledAt: '2026-11-11T15:00:00.000Z' } }));
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE, 'POST /billing/cancel': cancel }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }));
    expect(cancel).toHaveBeenCalled();
    expect(await screen.findByText(/Assinatura cancelada. Seu acesso vai até 11\/12/)).toBeInTheDocument();
  });

  it('Pix anual: vencimento e o botão de pagar o próximo ano', async () => {
    renderApp(<SubscriptionPanel />, {
      api: fakeApi({ 'GET /me/subscription': { ...ACTIVE, billingCycle: 'yearly', billing: { ...BILLING, paymentMethod: 'pix', cardLast4: null, pixRenewalDue: true } } }),
    });
    expect(await screen.findByText(/Vence em 11\/12/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pagar o próximo ano' })).toHaveAttribute('href', '/planos');
  });

  it('faixa do Pix no app a 7 dias do fim (M4)', async () => {
    renderApp(<AppShell />, {
      path: '/*',
      api: fakeApi({ 'GET /me/subscription': { ...ACTIVE, billingCycle: 'yearly', billing: { ...BILLING, paymentMethod: 'pix', pixRenewalDue: true } } }),
    });
    expect(await screen.findByText(/Seu plano anual vence em 11\/12/)).toBeInTheDocument();
  });
});
```

Em `privacy-page.test.tsx`, acrescente (com o `render` e o import que o arquivo já usa):

```tsx
  it('diz que os pagamentos são do Mercado Pago e que não guardamos o cartão (M11)', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/Mercado Pago:/)).toBeInTheDocument();
    expect(screen.getByText(/não guarda os dados do cartão/)).toBeInTheDocument();
  });
```

Run (em `apps/web`): `npx vitest run src/features/subscription/subscription-panel.test.tsx src/features/legal` — Expected: FAIL.

- [ ] **Step 2: Painel da assinatura e faixa do Pix**

`apps/web/src/features/subscription/subscription-panel.tsx`:

```tsx
import { PLAN_PRICES_CENTS, type SubscriptionDTO } from '@fincontrol/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Panel } from '../../components/ui/panel';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { useSubscription } from './api';
import { useCancelSubscription, useChangeCard } from './billing-api';
import { formatDayMonth } from './blocked-screen';
import { CardForm } from './card-form';

const PLAN = { essential: 'Essencial', pro: 'Pro' } as const;
const CYCLE = { monthly: 'mensal', yearly: 'anual' } as const;

function title(sub: SubscriptionDTO): string {
  const paid = sub.billing?.paidPlan;
  if (sub.status === 'courtesy') return 'Pro de cortesia';
  if (!paid) return 'Sem plano';
  return `${PLAN[paid]} ${CYCLE[sub.billingCycle ?? 'monthly']}`;
}

/** Perfil → Assinatura (M8): plano, próxima cobrança, cartão, trocar plano, trocar cartão e cancelar. */
export function SubscriptionPanel() {
  const { data: sub } = useSubscription();
  const cancel = useCancelSubscription();
  const changeCard = useChangeCard();
  const [confirm, setConfirm] = useState(false);
  const [newCard, setNewCard] = useState(false);
  if (!sub?.enforced || !sub.billing) return null;
  const b = sub.billing;
  const end = b.currentPeriodEnd ? formatDayMonth(b.currentPeriodEnd) : null;
  const card = b.paymentMethod === 'card';
  const live = card && !b.canceledAt && (sub.status === 'trial' || sub.status === 'active');

  return (
    <Panel className="grid gap-4 p-6">
      <div>
        <h2 className="font-semibold">Assinatura</h2>
        <p className="text-lg font-bold">{title(sub)}</p>
        {sub.status === 'trial' && sub.trialEndsAt && card && (
          <p className="text-sm text-muted">Teste até {formatDayMonth(sub.trialEndsAt)}; a primeira cobrança é nesse dia.</p>
        )}
        {live && sub.status === 'active' && end && <p className="text-sm text-muted">Próxima cobrança em {end}.</p>}
        {card && b.cardLast4 && <p className="text-sm text-muted">Cartão final {b.cardLast4}.</p>}
        {(b.pendingPlan || b.pendingCycle) && (
          <p className="text-sm text-muted">
            Na renovação: {PLAN[b.pendingPlan ?? b.paidPlan ?? 'essential']} {CYCLE[b.pendingCycle ?? sub.billingCycle ?? 'monthly']}.
          </p>
        )}
        {b.canceledAt && end && <p className="text-sm font-semibold">Assinatura cancelada. Seu acesso vai até {end}.</p>}
        {b.paymentMethod === 'pix' && end && <p className="text-sm text-muted">Pago no Pix. Vence em {end}.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Link to="/planos" className="inline-flex h-10 items-center rounded-full border border-border px-4 text-sm font-semibold">
          {b.paymentMethod === 'pix' ? 'Pagar o próximo ano' : 'Trocar plano'}
        </Link>
        {live && (
          <>
            <Button variant="secondary" onClick={() => setNewCard(true)}>
              Trocar cartão
            </Button>
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Cancelar assinatura
            </Button>
          </>
        )}
      </div>
      {confirm && (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirm(false)}
          title="Cancelar a assinatura?"
          description={`Você não será mais cobrado. O acesso continua até ${end ?? 'o fim do período'}.`}
        >
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={cancel.isPending}
              onClick={() =>
                cancel.mutate(undefined, {
                  onSuccess: () => {
                    setConfirm(false);
                    toast.success('Assinatura cancelada.');
                  },
                  onError: (err) => toast.error(err.message),
                })
              }
            >
              Sim, cancelar
            </Button>
          </div>
        </Dialog>
      )}
      {newCard && ensureMercadoPago() && (
        <Dialog open onOpenChange={(o) => !o && setNewCard(false)} title="Trocar o cartão" description="As próximas cobranças vão para o cartão novo.">
          <CardForm
            amountCents={PLAN_PRICES_CENTS[b.paidPlan ?? 'pro'][sub.billingCycle ?? 'monthly']}
            onToken={async (cardToken, last4) => {
              await changeCard.mutateAsync({ cardToken, ...(last4 ? { cardLast4: last4 } : {}) });
              setNewCard(false);
              toast.success('Cartão trocado.');
            }}
          />
        </Dialog>
      )}
    </Panel>
  );
}
```

`apps/web/src/features/subscription/pix-renewal-banner.tsx`:

```tsx
import { QrCode } from 'lucide-react';
import { Link } from 'react-router';
import { formatDayMonth } from './blocked-screen';

/** M4: o Pix anual não renova sozinho; 7 dias antes do fim, a faixa chama para pagar o próximo ano. */
export function PixRenewalBanner({ endsAt }: { endsAt: string }) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-banana-soft py-1.5 pl-3.5 pr-1.5 text-sm ring-1 ring-banana/60">
      <QrCode aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span className="mr-auto font-semibold">Seu plano anual vence em {formatDayMonth(endsAt)}</span>
      <Link to="/planos" className="whitespace-nowrap rounded-full px-3 py-1 font-semibold underline-offset-2 hover:underline">
        Pagar no Pix
      </Link>
    </div>
  );
}
```

Em `app-shell.tsx`, `import { PixRenewalBanner } from '../features/subscription/pix-renewal-banner';`, e depois do `trialDays`:

```tsx
  const pixEnd = subscription?.enforced && subscription.billing?.pixRenewalDue ? subscription.billing.currentPeriodEnd : null;
```

No `<header>`, logo depois do bloco do `TrialBanner`:

```tsx
          {pixEnd && (
            <div className="order-last w-full sm:order-none sm:w-auto">
              <PixRenewalBanner endsAt={pixEnd} />
            </div>
          )}
```

Em `profile-page.tsx`, `import { SubscriptionPanel } from '../subscription/subscription-panel';` e, logo depois do primeiro `</Panel>` (nome e aparência), `<SubscriptionPanel />`.

- [ ] **Step 3: Privacidade (M11)**

Em `privacy-page.tsx`, na lista "Com quem compartilhamos", depois do item da Vercel:

```tsx
          <li>
            <strong>Mercado Pago:</strong> processa os pagamentos da assinatura (cartão e Pix). Os dados do cartão são digitados no
            formulário do próprio Mercado Pago e vão direto para ele; o FinControl não guarda os dados do cartão, só o código da
            assinatura e os 4 últimos dígitos, para mostrar no seu perfil. O Mercado Pago recebe o seu e-mail e trata os dados do
            pagamento conforme a política de privacidade dele.
          </li>
```

- [ ] **Step 4: CSP**

Em `apps/web/vercel.json`, troque o valor da `Content-Security-Policy` pelo ponto de partida do item 8 da documentação (o passo 6 fecha a lista):

```
default-src 'self'; script-src 'self' https://sdk.mercadopago.com https://www.mercadopago.com https://http2.mlstatic.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.mercadopago.com https://http2.mlstatic.com; font-src 'self' data: https://http2.mlstatic.com; connect-src 'self' https://fincontrol-api-gb.vercel.app https://ojywswdjhjmwnfhalntl.supabase.co https://api.mercadopago.com https://*.mercadopago.com https://*.mercadolibre.com; frame-src https://*.mercadopago.com https://*.mercadolibre.com; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'
```

- [ ] **Step 5: Ver passar**

Run (raiz): `npm test -w @fincontrol/web`, `npm run lint`, `npm run typecheck` — Expected: PASS.

- [ ] **Step 6: CSP na prévia (com o DevOps)**

Depois do push do DevOps, abrir a prévia da web no Chrome (`claude-in-chrome`), entrar com uma conta de teste, abrir `/planos`, escolher o Pro e ler o console com `read_console_messages` filtrando `Content Security Policy|Refused to`. Para cada domínio do Mercado Pago bloqueado (`*.mercadopago.com`, `*.mercadolibre.com`, `*.mlstatic.com`, `*.mercadolivre.com`), acrescentar o domínio só na diretiva que reclamou, commitar e repetir até o console ficar limpo com o Brick carregado. Anotar a lista final no HANDOFF.

- [ ] **Step 7: Validação visual (360, 390 e 1440 px)**

Com `npm run dev:api`, `npm run dev -w @fincontrol/web` e as credenciais de teste locais (Task 0), capturar `/planos` (aguardando pagamento, com o Brick aberto e com o QR code do Pix), o Perfil → Assinatura (cartão, cancelada e Pix) e a faixa do Pix, nas três larguras, sem rolagem lateral. Salvar em `docs/equipe/capturas/sp25/` (fora do git).

- [ ] **Step 8: Commit**

```bash
git add apps/web
git commit -m "feat(web): assinatura no perfil (cancelar e trocar cartão), faixa do Pix anual, privacidade e CSP do Mercado Pago (sub-projeto 25)"
```

---

### Task 12: E2E com a conta nova aguardando pagamento, e o HANDOFF

**Files:**
- Modify: `e2e/tests/helpers.ts`, `e2e/tests/subscription-db.ts`, `e2e/tests/planos.spec.ts`, `docs/HANDOFF.md`

**Interfaces:**
- Consumes: Tasks 4 e 10.
- Produces: `startTrial(userId: string): Promise<void>` em `subscription-db.ts`; `signUp(page, { name, email, password?, keepIncomplete? })`.

O E2E roda com a chave ligada e sem Mercado Pago (sem rede): o Brick não carrega, então "cadastrar o cartão" é simulado no banco, como o SP24 já faz com o plano.

- [ ] **Step 1: Helper**

Em `e2e/tests/subscription-db.ts`:

```ts
/** Simula o cartão cadastrado (sub-projeto 25): a conta aguardando pagamento entra no teste de 7 dias. */
export async function startTrial(userId: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const updated = await client.query(
      `UPDATE subscriptions SET status = 'trial', plan = 'pro', billing_cycle = 'monthly', trial_ends_at = now() + interval '7 days'
       WHERE user_id = $1 AND status = 'incomplete'`,
      [userId],
    );
    if (updated.rowCount !== 1) throw new Error(`Conta ${userId} não estava aguardando pagamento`);
  } finally {
    await client.end();
  }
}
```

Em `e2e/tests/helpers.ts`:

```ts
import { currentUserId, startTrial } from './subscription-db';

export async function signUp(page: Page, opts: { name: string; email: string; password?: string; keepIncomplete?: boolean }) {
  await page.goto('/entrar?modo=cadastro');
  await page.getByLabel('Nome').fill(opts.name);
  await page.getByLabel('E-mail').fill(opts.email);
  await page.getByLabel('Senha').fill(opts.password ?? 'senha-segura-123');
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page).toHaveURL('/');
  // Sub-projeto 25: a conta nova espera o cartão; o E2E não fala com o Mercado Pago, então o teste começa pelo banco.
  await expect(page.getByRole('heading', { name: /Escolha seu plano/ })).toBeVisible();
  if (opts.keepIncomplete) return;
  await startTrial(await currentUserId(page));
  await page.reload();
  await expect(page.getByRole('heading', { name: /Escolha seu plano/ })).toHaveCount(0);
}
```

(Se `helpers.ts` e `subscription-db.ts` passarem a se importar em ciclo, mova o `currentUserId` para `helpers.ts` e importe de lá no outro.)

- [ ] **Step 2: Teste novo em `planos.spec.ts`**

Dentro do `for (const size of SIZES)`, no `test.describe`:

```ts
    test('conta nova aguardando pagamento: só a escolha do plano, sem o app, e sai', async ({ page }) => {
      await signUp(page, { name: 'Iara Inicio', email: uniqueEmail('aguarda'), keepIncomplete: true });
      await expect(page.getByText(/7 dias do Pro grátis/)).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Principal' })).toHaveCount(0);
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('button', { name: 'Escolher Pro' }).click();
      // Sem o Mercado Pago no E2E: o aviso de indisponível, nunca uma tela quebrada.
      await expect(page.getByText(/pagamento está indisponível agora/)).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('button', { name: 'Sair' }).click();
      await expect(page).toHaveURL(/\/entrar/);
    });
```

No teste existente `'teste → Essencial ...'`, a linha `await expect(page.getByText('Teste do Pro: faltam 7 dias')).toBeVisible();` continua valendo (o `startTrial` dá os 7 dias).

- [ ] **Step 3: Rodar o E2E inteiro**

Run (raiz): `npm run test:e2e` — Expected: tudo passa (os do SP24 e os 3 novos, um por largura). Se algum spec usar `signUp` e logo depois contar com algo que mudou com o reload, ajuste só esse spec.

- [ ] **Step 4: HANDOFF**

Em `docs/HANDOFF.md`, no topo, uma seção "Sub-projeto 25: pagamento com Mercado Pago", no mesmo formato da do SP24, com:
- spec e plano;
- o que entrou na API (rotas, webhook, `billing_events`, `incomplete`, migration `20261203120000_pagamento_mercado_pago`) e na web;
- os números das suítes e a CSP final;
- **onde ficam as credenciais**: `.secrets/mercadopago.test.env`; na Vercel, prévias da API com `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` e `MP_TEST_PAYER_EMAIL` e prévias da web com `VITE_MP_PUBLIC_KEY`; **produção sem nenhuma**;
- a URL de teste do webhook no painel;
- o que a documentação mudou na spec (Pix por orders, comprador de teste) e o ponto de atenção da tolerância de cobrança;
- para o lançamento: credenciais de produção, URL de produção do webhook, **apagar `MP_TEST_PAYER_EMAIL`** e ligar `BILLING_ENFORCED`.

- [ ] **Step 5: Commit**

```bash
git add e2e docs/HANDOFF.md
git commit -m "test(e2e): conta nova aguardando pagamento e o teste começando pelo cartão simulado; registro do sub-projeto 25 no HANDOFF"
```

---

### Task 13: Migration aprovada e ensaio de ponta a ponta no sandbox (critérios 9 e 10)

Pré-requisitos: Task 0 concluída; branch com push e prévias da API e da web no ar (DevOps); suítes verdes.

- [ ] **Step 1: Aprovação da migration (Orquestrador → usuário)**

As prévias usam o banco de produção (item 10 da documentação). O Orquestrador mostra ao usuário o SQL da migration e o resultado do teste contra a estrutura de produção (Task 1, Step 7) e pede aprovação explícita. Com o "sim", o próprio usuário roda (o classificador bloqueia o agente):

```bash
! cd C:/Users/botel/OneDrive/Desktop/.maestri/floors/fincontrol--featpagamento-mercado-pago/apps/api && node --env-file=C:/Users/botel/OneDrive/Desktop/FinControl/.secrets/api.production.env ../../node_modules/prisma/build/index.js migrate deploy
```

Expected: `1 migration applied` (`20261203120000_pagamento_mercado_pago`). A produção continua com `BILLING_ENFORCED=false`: nada muda para ninguém.

- [ ] **Step 2: Webhook de teste apontando para a prévia**

O usuário confere no painel que a **URL modo teste** é a URL fixa do branch na prévia da API e que os eventos `payment`, `subscription_preapproval`, `subscription_authorized_payment` e `order` estão marcados. Na prévia, o DevOps faz `vercel curl` em `POST /api/v1/billing/webhook` sem assinatura → **401**.

- [ ] **Step 3: Roteiro do ensaio (na prévia da web, a 390 px e a 1440 px)**

Cada passo anota a hora, o que apareceu na tela, o estado em `GET /me/subscription` e o id no painel do Mercado Pago (Suas integrações → Webhooks → histórico; Assinaturas). Nunca anotar número de cartão, CPF ou token.

1. **Critério 1 (aprovado), conta A:** criar conta nova com e-mail único → "Escolha seu plano" → Pro mensal → um cartão de crédito da página de cartões de teste, titular **APRO**, CPF 12345678909 → vira o app com "Teste do Pro: faltam 7 dias". No painel, a assinatura `authorized` com a próxima cobrança no fim do teste; no Perfil, "Cartão final NNNN".
2. **Critério 1 (recusado), conta B:** outra conta nova, titular **OTHE** → "Cartão recusado. Confira os dados ou use outro cartão.", e a conta continua em "Escolha seu plano".
3. **Critério 2 (Pix), conta C:** outra conta nova → Essencial → Anual → Pix → QR code e copia e cola na tela → o pedido de teste (`first_name` APRO) passa a pago sozinho → o aviso `order` chega → a tela vira o app, com `currentPeriodEnd` = +12 meses. No histórico de webhooks, **reenviar** o mesmo aviso → nada muda.
4. **Critério 6, conta A:** trocar o cartão (titular APRO, outro cartão de teste) → "Cartão final" novo; cancelar → "Assinatura cancelada. Seu acesso vai até …", e no painel a assinatura `cancelled`.
5. **Critérios 4 e 5 (cobrança na hora):** excluir a conta A pelo Perfil e criar de novo com o **mesmo e-mail** → ela nasce bloqueada ("Sua assinatura terminou", porque o e-mail já testou, P9) → "Escolher plano" → Essencial mensal, titular APRO → cobrança na hora → aviso `subscription_authorized_payment` aprovado → `active` com o período novo. Depois, upgrade para o Pro → Pro na hora, e no painel o valor da assinatura vira R$ 19,99.
6. **Item 5 da documentação:** na conta do passo 5, trocar de mensal para anual. Se o Mercado Pago aceitar o `PUT` com a frequência, o Perfil mostra "Na renovação: … anual". Se recusar, anotar a mensagem e levar ao Orquestrador (a troca de ciclo passa a pedir o cartão de novo).
7. **Critério 7:** no branch, `git grep -nE "[0-9]{13,19}" -- apps packages` → nenhum número de cartão. Nos logs da prévia (`vercel logs`, pelo DevOps), procurar `card_token`, `cardToken` e `tok_` → nenhum.
8. **Limpeza:** excluir pelo Perfil as contas de teste criadas (cada exclusão cancela antes a assinatura no Mercado Pago, Review Focus 1; conferir no painel).

A cobrança recusada na renovação e a assinatura cancelada pelo próprio Mercado Pago (critério 4) não têm como ser provocadas no sandbox sem esperar o ciclo; ficam cobertas pelos testes com o Mercado Pago falso (Task 8), e o ensaio registra isso.

- [ ] **Step 4: Registrar no HANDOFF**

Acrescentar à seção do sub-projeto 25 o "Ensaio no sandbox", com a data, os passos, o resultado de cada critério e as capturas (`docs/equipe/capturas/sp25/ensaio/`, fora do git).

- [ ] **Step 5: Commit**

```bash
git add docs/HANDOFF.md
git commit -m "docs: ensaio de ponta a ponta do pagamento no sandbox do Mercado Pago (sub-projeto 25)"
```
