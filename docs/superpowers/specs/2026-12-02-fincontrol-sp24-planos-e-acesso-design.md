# Sub-projeto 24 — Planos e acesso (design)

_2026-12-02. Segundo dos quatro sub-projetos da assinatura (SP23 backup → **SP24 planos e acesso** → pagamento com Mercado Pago → escala e lançamento). Decisões do usuário em 2026-12-01 e 2026-12-02; as marcadas com **(recomendação)** foram delegadas ao Orquestrador ("pode ir resolvendo") e o usuário confere nesta spec._

## Objetivo

O FinControl passa a ter dois planos pagos e nenhum gratuito. Este sub-projeto cria **o estado da assinatura de cada conta, o que cada plano libera, o bloqueio sem pagamento e a exclusão depois da carência**, sem cobrar ninguém: a cobrança é o próximo sub-projeto (Mercado Pago), que só troca quem muda o estado.

## Decisões

| # | Decisão | Origem |
|---|---|---|
| P1 | **Essencial R$ 10,99/mês** e **Pro R$ 19,99/mês**; anual com 2 meses grátis: **R$ 109,90** e **R$ 199,90**. Sem plano grátis. | Usuário |
| P2 | **Essencial:** contas, cartões e faturas; lançamentos, recorrências, categorias, subcategorias e tags; orçamento e metas; calendário e avisos de vencimento no celular; importação OFX/CSV; o resumo do mês e os relatórios na tela; app instalável. **Pro:** tudo do Essencial + assistente com IA, exportação de relatórios em PDF e Excel (com as análises), patrimônio, dívidas com plano de quitação e empréstimos com a comparação do Banco Central. | Usuário (a fronteira "relatórios na tela no Essencial, exportação no Pro" é **recomendação**) |
| P3 | Toda conta nova começa com **7 dias de teste do Pro**. O cartão no cadastro e a cobrança automática no fim do teste chegam no sub-projeto do pagamento; aqui o teste só conta os dias. | Usuário |
| P4 | Sem plano pago depois do teste ou de um cancelamento: **acesso bloqueado na hora**, dados guardados **30 dias**, depois **apagados** (a mesma exclusão de conta que já existe, LGPD). | Usuário |
| P5 | Sem domínio próprio ainda: **os avisos de exclusão aparecem só dentro do app** (tela de bloqueio com a contagem de dias). O envio de e-mail fica como uma porta pronta (`Notifier`), ligada quando o domínio existir. | Usuário |
| P6 | **Pro → Essencial:** os dados do Pro (patrimônio, dívidas, empréstimos, conversas do assistente) **ficam guardados atrás do cadeado**; voltando ao Pro, está tudo lá. O patrimônio sai do painel do Essencial. | **Recomendação** |
| P7 | No Essencial, os recursos do Pro aparecem **com cadeado**; tocar abre uma tela com a prévia do que ele faria com os dados da pessoa (contagem real, sem mostrar o conteúdo) e o botão **"Fazer upgrade"**. | Usuário |
| P8 | Conta do usuário e da namorada: **Pro de cortesia**, sem vencimento, por e-mail numa lista de ambiente (`COURTESY_EMAILS`), como já é feito com `AI_ALLOWED_EMAILS`. | Usuário |
| P9 | **Um teste por pessoa:** a conta guarda que já usou o teste; excluir e recriar a conta com o mesmo e-mail não dá outro teste (o e-mail fica numa lista de "já testou", com hash, como o "lembrar" da exclusão de conta já faz). | **Recomendação** |
| P10 | A demo do site continua igual (sem cadastro, apagada em 7 dias) e **sempre vê o Pro**, porque é a vitrine. | Usuário |
| P11 | **Chave geral `BILLING_ENFORCED`** (variável de ambiente da API). Desligada: todo mundo é tratado como Pro e nada é bloqueado, como hoje. Ligada: as regras valem. **Fica desligada em produção até o sub-projeto do lançamento**, porque sem o pagamento ninguém conseguiria sair do bloqueio. Liga em desenvolvimento, nos testes e nas prévias. | **Recomendação** (necessária: sem ela, publicar este sub-projeto bloquearia contas reais) |
| P12 | Contas reais que já existirem no dia do lançamento (fora a cortesia) ganham **7 dias de teste a partir do lançamento**, não do cadastro. Na prática: a migration cria para as contas existentes uma linha `trial` com `trial_ends_at` **nulo** ("começa no lançamento", tratado como Pro), e o passo de lançamento (sub-projeto D) preenche `trial_ends_at = lançamento + 7 dias` para toda linha `trial` com data nula ou já vencida, antes de ligar `BILLING_ENFORCED`. Assim, quem se cadastrar com a chave desligada também não é bloqueado no dia em que ela liga. | **Recomendação** |

## Estados da assinatura

Uma linha por conta, na tabela nova `subscriptions` (1:1 com o perfil):

| Estado | Acesso | Como entra | Como sai |
|---|---|---|---|
| `trial` | Pro | Conta nova (P3); contas existentes no lançamento (P12) | Fim dos 7 dias → `expired`; pagamento confirmado → `active` |
| `active` | O plano pago (`essential` ou `pro`) | Pagamento confirmado (sub-projeto do pagamento) | Cancelamento no fim do período pago, ou pagamento recusado sem recuperação → `expired` |
| `expired` | **Bloqueado** | Fim do teste ou do período pago | Pagamento → `active`; 30 dias sem pagar → conta **apagada** |
| `courtesy` | Pro, sem vencimento | `COURTESY_EMAILS` (P8) | Sair da lista |

Campos: `user_id` (PK, FK do perfil, cascata), `status`, `plan` (`essential` \| `pro`, nulo no `trial`/`expired`), `billing_cycle` (`monthly` \| `yearly`, nulo fora do `active`), `trial_ends_at`, `current_period_end`, `expired_at`, `provider`, `provider_ref` (preenchidos pelo pagamento), `created_at`, `updated_at`. Tabela à parte `trial_history (email_hash PK, used_at)` para P9.

O **plano efetivo** de uma conta (o que o código consulta) é uma função pura `effectivePlan(subscription, now, enforced)` → `'pro' | 'essential' | 'blocked'`, com o fim do teste e do período calculados na hora (sem depender do cron para liberar ou bloquear no minuto certo).

## Onde a regra vale

- **API (a fonte da verdade):** um middleware `requirePlan('pro')` nas rotas do Pro (`/assistant`, `/assets`, `/net-worth`, `/debts`, `/loans`, `/banks`, e as rotas de exportação em PDF e Excel de `/reports`) responde **402** com `{ code: 'plan_required', plan: 'pro' }`. Um middleware `requireActive` em todas as rotas autenticadas, exceto `/me`, `/me/subscription`, a exclusão de conta e a exportação dos próprios dados (LGPD), responde **402** com `{ code: 'subscription_expired', deleteAt }` quando o plano efetivo é `blocked`. O painel (`/dashboard`) omite o patrimônio quando o plano efetivo não é Pro (P6).
- **`GET /me/subscription`:** estado, plano efetivo, dias restantes do teste, `deleteAt` (expirado + 30 dias) e se a cobrança está ligada. É o que a web usa para desenhar tudo.
- **Web:** um hook `useSubscription()`; itens do menu do Pro com cadeado; tela de prévia + "Fazer upgrade" (P7) com a contagem dos dados guardados (P6); faixa discreta "Teste do Pro: faltam N dias" durante o `trial`; **tela de bloqueio** quando `blocked`: "Sua assinatura terminou. Seus dados ficam guardados até DD/MM (faltam N dias)", com os botões "Escolher plano" (leva à página de planos; o pagamento entra no próximo sub-projeto), "Baixar meus dados" e "Excluir minha conta". Paridade total entre celular e computador.
- **Site:** a seção de planos mostra Essencial e Pro com os preços de P1, os recursos de P2 e "7 dias grátis do Pro"; o plano Grátis sai do site, do JSON-LD e dos textos ("Criar conta grátis" vira "Começar teste grátis").

## Rotina diária

Uma rota de cron nova (`/internal/cron/subscriptions`, diária), ou dentro da rotina diária que já existe, se o plano gratuito da Vercel limitar o número de crons:
1. passa para `expired` (gravando `expired_at`) quem terminou o teste ou o período sem pagamento;
2. **apaga as contas** `expired` há mais de 30 dias, com a mesma exclusão de conta já usada (Auth + dados), em lotes pequenos e com registro no log (sem e-mail nem nome);
3. com `BILLING_ENFORCED` desligada, não faz nada.

## Fora do escopo

- Cobrança, cartão, troca de plano paga e cancelamento pelo provedor (sub-projeto do pagamento).
- E-mails de aviso (porta pronta; entra com o domínio).
- Ligar `BILLING_ENFORCED` em produção (sub-projeto do lançamento).

## Critérios de aceite

1. `effectivePlan` coberto por testes de cada estado, das bordas do teste (6 dias e 23 h, 7 dias exatos) e da chave desligada.
2. Com `BILLING_ENFORCED` ligada: conta em `trial` usa tudo; `active essential` recebe 402 `plan_required` nas rotas do Pro e o painel sem patrimônio; `expired` recebe 402 `subscription_expired` em tudo, exceto `/me`, a assinatura, a exportação dos dados e a exclusão; `courtesy` usa tudo.
3. Com a chave desligada, o comportamento é idêntico ao de hoje (a suíte atual da API passa sem mudança).
4. A rotina expira quem deve, apaga só contas `expired` há mais de 30 dias (teste com 29 e 31 dias) e não toca em `trial`, `active`, `courtesy` nem na demo.
5. Recriar a conta com o mesmo e-mail não dá um segundo teste (P9).
6. Web: cadeado, prévia com contagem real, faixa do teste e tela de bloqueio, no celular (360 e 390 px) e no computador (1440 px), com E2E; os dados do Pro voltam ao reativar o Pro.
7. Site: dois planos, sem "Grátis"; JSON-LD conferido contra `pricing.ts`; Lighthouse do site mantém 95 ou mais.
8. Migration sem perda: contas existentes recebem a linha de assinatura conforme P8 e P12 (`trial` com `trial_ends_at` nulo, ou `courtesy`); a demo recebe `courtesy` implícito (P10); testada contra uma cópia da estrutura de produção antes de aplicar.
9. Existe o comando de lançamento (script ou rota interna protegida) que preenche os testes de P12; ele é testado, mas só roda no sub-projeto D.
