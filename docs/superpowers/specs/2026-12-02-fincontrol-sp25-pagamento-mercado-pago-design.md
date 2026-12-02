# Sub-projeto 25 — Pagamento com Mercado Pago (design)

_2026-12-02. Terceiro dos quatro sub-projetos da assinatura (SP23 backup → SP24 planos e acesso → **SP25 pagamento** → lançamento). Decisões do usuário em 2026-12-01 e 2026-12-02; as marcadas com **(recomendação)** foram apresentadas no desenho e aprovadas em bloco ("Aprovado")._

## Objetivo

Ligar a cobrança real ao sistema de planos do SP24: a pessoa cadastra o cartão (ou paga o anual no Pix) dentro do FinControl, e o estado da assinatura (`subscriptions`) passa a ser mudado pelos avisos do Mercado Pago. Tudo testado no **sandbox**; a cobrança de verdade só liga no lançamento.

## Decisões

| # | Decisão | Origem |
|---|---|---|
| M1 | Provedor **Mercado Pago**, conta no **CPF** do usuário (sem CNPJ por ora). A aplicação de desenvolvedor é criada pelo usuário, guiado pelo Orquestrador; as credenciais nunca passam pelo chat (vão direto para a Vercel e para `.secrets/`). | Usuário |
| M2 | O cartão é digitado **dentro do FinControl**, no formulário oficial do Mercado Pago (Bricks, SDK `@mercadopago/sdk-react`/`sdk-js`). O número do cartão vai direto ao Mercado Pago; a API recebe só o `card_token` de uso único. A pessoa não precisa ter conta no Mercado Pago. | Usuário |
| M3 | **Mensal e anual no cartão**, com renovação automática: assinatura do Mercado Pago (`/preapproval`, status `authorized`, `external_reference` = id da conta), valor e frequência do plano (P1 do SP24: 1099/10990/1999/19990 centavos; 1 ou 12 meses). | Usuário |
| M4 | **Pix só no anual**, pagamento único (`/v1/payments`, `payment_method_id: pix`), sem teste. Não renova sozinho: **7 dias antes do fim**, aviso no app para pagar o próximo ano. | Usuário |
| M5 | **Cadastro exige o cartão para o teste**: conta nova nasce **"aguardando pagamento"** (estado novo `incomplete`), presa na tela "Escolha seu plano" até cadastrar o cartão (→ `trial` de 7 dias do Pro, primeira cobrança no 8º dia: `start_date` = fim do teste) ou pagar o anual no Pix (→ `active` direto). `incomplete` sem pagamento é apagada em 30 dias, como `expired`. | Usuário (o estado `incomplete` é **recomendação**) |
| M6 | **Cobrança recusada:** o Mercado Pago tenta de novo; a pessoa mantém o acesso até `current_period_end`. Se o Mercado Pago desistir (assinatura `cancelled`/`paused` por falta de pagamento), a rotina diária do SP24 expira no fim do período e começa a carência de 30 dias. | **Recomendação** |
| M7 | **Upgrade Essencial → Pro:** acesso ao Pro **na hora**; o valor novo (`transaction_amount` da assinatura) vale **a partir da próxima cobrança**, sem cobrança proporcional. **Downgrade** e troca **mensal ↔ anual**: agendados para a renovação (`pending_plan`, `pending_cycle`). | **Recomendação** |
| M8 | **Cancelar** no Perfil (um toque, com confirmação): cancela a assinatura no Mercado Pago; o acesso segue até `current_period_end`, depois o fluxo do SP24 (expira, 30 dias, apaga). **Trocar o cartão** no Perfil, pelo mesmo formulário (novo `card_token` na assinatura). | **Recomendação** |
| M9 | **Avisos do Mercado Pago (webhook)**: `POST /api/v1/billing/webhook`, público, com a assinatura `x-signature` conferida pelo segredo da aplicação; **o corpo nunca é usado como verdade**: a API busca o recurso (`preapproval`, `authorized_payment`, `payment`) na API do Mercado Pago pelo id e só então muda o estado. Cada aviso é processado **uma vez** (tabela `billing_events` com o id do evento), em transação com a trava por conta (`lockProfile`) já usada no SP24. | **Recomendação** |
| M10 | Tudo continua atrás da chave `BILLING_ENFORCED` do SP24 (desligada em produção até o lançamento). Credenciais de **teste** do Mercado Pago no desenvolvimento, nos testes e nas prévias; as de **produção** só no lançamento. | **Recomendação** |
| M11 | Política de privacidade: uma linha nova dizendo que os pagamentos são processados pelo Mercado Pago e que o FinControl não guarda dados do cartão (só o id da assinatura e os 4 últimos dígitos, se o Mercado Pago os informar, para mostrar no Perfil). | **Recomendação** |

## Dados (migration nova; pede aprovação do usuário antes da produção)

- `SubscriptionStatus` ganha `incomplete`.
- `subscriptions` ganha `pending_plan` (`PaidPlan`, nulo), `pending_cycle` (`BillingCycle`, nulo), `payment_method` (`card` \| `pix`, nulo), `card_last4` (texto, nulo). `provider`/`provider_ref` (já existem) guardam `mercadopago` e o id da assinatura (cartão) ou do pagamento (Pix).
- Tabela `billing_events` (`id` do evento do Mercado Pago, `type`, `resource_id`, `received_at`, `processed_at`): idempotência e registro (sem dados do cartão nem do pagador).
- `effectivePlan` (SP24) trata `incomplete` como `blocked` (com a tela "Escolha seu plano", não a de "assinatura terminou"); a rotina diária apaga `incomplete` criadas há mais de 30 dias.

## API

| Rota | O que faz |
|---|---|
| `POST /billing/subscribe` `{ plan, cycle, cardToken }` | Cria a assinatura no Mercado Pago (M3); `incomplete` → `trial` (primeira vez, com `start_date` no fim do teste) ou `expired` → `active` (volta sem teste, cobrança na hora). |
| `POST /billing/pix` `{ plan }` | Cria o pagamento Pix do anual (M4); devolve o QR code e o "copia e cola"; o estado só muda pelo aviso de pagamento aprovado. |
| `POST /billing/change` `{ plan, cycle }` | Upgrade imediato ou mudança agendada (M7). |
| `POST /billing/cancel` | Cancela no Mercado Pago (M8). |
| `POST /billing/card` `{ cardToken }` | Troca o cartão (M8). |
| `POST /billing/webhook` | Avisos (M9). Fora do `requireAuth`; responde 200 rápido, inclusive para eventos já processados. |

As rotas de pagamento da pessoa ficam liberadas para a conta `incomplete`/`expired` (são a saída do bloqueio), além das quatro do SP24. Erros do Mercado Pago viram mensagens em português ("Cartão recusado. Confira os dados ou use outro cartão."), sem repassar detalhes técnicos.

## Web

- **"Escolha seu plano"** (`/planos`, que hoje diz "chega em breve"): Essencial/Pro, mensal/anual, e o formulário do Mercado Pago (cartão; Pix só no anual, com QR code e "copia e cola", esperando o aviso). Aparece para `incomplete` (no lugar do app), para `expired` (pelo "Escolher plano" da tela de bloqueio) e no upgrade.
- **Perfil → Assinatura:** plano atual, próxima cobrança, cartão (final 1234), trocar plano, trocar cartão, cancelar; no Pix anual, a data de vencimento.
- **Faixa do Pix anual** 7 dias antes do fim (M4).
- A CSP passa a permitir os domínios do SDK do Mercado Pago (só os necessários, conferidos na documentação no dia).
- Paridade celular/computador (360, 390 e 1440 px).

## Fora do escopo

- Ligar `BILLING_ENFORCED` e as credenciais de produção (lançamento).
- Site com os planos (Task 12 do SP24, no lançamento).
- Nota fiscal (CPF; volta quando houver CNPJ).
- Pix recorrente e boleto.
- E-mails (sem domínio; os avisos ficam no app).

## Critérios de aceite

1. Conta nova com a chave ligada fica em "Escolha seu plano"; com o cartão de teste aprovado vira `trial` de 7 dias com a assinatura criada no sandbox e `start_date` no fim do teste; com o cartão recusado continua `incomplete` com a mensagem em português.
2. Pix anual no sandbox: QR code exibido; aviso de pagamento aprovado → `active` anual com `current_period_end` = +12 meses; aviso repetido não muda nada.
3. Webhook: `x-signature` inválida → 401 sem efeito; válida → busca o recurso no Mercado Pago (mock nos testes) e muda o estado; o mesmo evento duas vezes → processado uma vez.
4. Cobrança aprovada → `active` com o período novo; recusada → acesso mantido até o fim do período; assinatura cancelada pelo Mercado Pago → expira no fim do período pela rotina diária.
5. Upgrade libera o Pro na hora e muda o valor da próxima cobrança; downgrade e troca de ciclo ficam agendados e entram na renovação.
6. Cancelar mantém o acesso até o fim do período; trocar o cartão atualiza a assinatura.
7. Nenhum dado de cartão no banco, nos logs ou no git; credenciais só em variáveis de ambiente.
8. Com a chave desligada, o app se comporta como hoje (suíte atual passa sem mudança).
9. Um ensaio de ponta a ponta no sandbox, com usuários e cartões de teste do Mercado Pago, documentado no HANDOFF.
10. Migration testada contra a estrutura de produção, sem aplicar sem aprovação.
