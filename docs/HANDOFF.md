# HANDOFF — FinControl

_Atualizado em 2026-12-09 (sub-projeto 26, upgrade do anual com desconto proporcional)._

## Sub-projeto 26: upgrade do anual com desconto proporcional (2026-12-08/09, branch feat/upgrade-anual-proporcional)

- **Spec:** `docs/superpowers/specs/2026-12-08-fincontrol-sp26-upgrade-anual-proporcional-design.md` (U1–U9). Quem está no Essencial anual passa para o Pro anual pagando só a diferença dos dias que faltam (`yearlyUpgradeQuote` no shared, a mesma conta na web e na API), no Pix (order) ou num pagamento avulso no cartão (Payments API). O vencimento não muda; no cartão, a assinatura do Mercado Pago vai para R$ 199,90 anual antes de o Pro valer.
- **Onde fica o estado (sem migration):** em `billing_events`. `upgrade-open:<id da conta>` é a última tentativa, com o tipo `upgrade_<pix|card>_<pending|rejected|held|applied>`. No Pix, o `resource_id` é a order (`ORD…`); no cartão, `card:<chave>` antes da cobrança e `card:<chave>:<pagamento>` depois. A chave é a de idempotência e vai também na referência externa do pagamento (`upg_<conta>_<chave>`), e é o `attemptId` que o resumo mostra. `upgrade-applied:<resource_id>` marca a diferença aplicada; `upgrade-held:<resource_id>`, a diferença paga e **retida**.

### Acerto manual de um upgrade RETIDO (`upgrade_held`)

Retido = a pessoa pagou a diferença, mas a API não aplicou o Pro (a oferta deixou de valer entre o pagamento e o aviso, ou o valor pago ficou abaixo da diferença do dia). A API respondeu 409 `upgrade_held`, o resumo mostra `upgradePayment.status = 'held'`, o log tem "diferença do upgrade paga e não aplicada", e **todo novo pedido de upgrade da conta dá 409 até este acerto**. O acerto é feito **só pelo comando da API** (`apps/api/src/modules/billing/upgrade-settlement.ts`), que usa o mesmo repositório e a mesma trava da conta da API: nada de `curl` nem de SQL à mão.

1. **Preparar as variáveis (uma vez por máquina):** crie `apps/api/.env.settle` (está no `.gitignore`) com `DATABASE_URL` e `DATABASE_CA_CERT` do banco de produção e `MP_ACCESS_TOKEN` de produção, tirados da Vercel (`vercel env pull`), nunca colados no chat.
2. **Achar a conta:** pelo e-mail no Supabase (`select id from auth.users where email = 'pessoa@exemplo.com';`) ou pelo log "diferença do upgrade paga e não aplicada". Para listar todas as retidas: `select substring(id from 14) as user_id, type, received_at from billing_events where id like 'upgrade-open:%' and type like 'upgrade\_%\_held';` (só leitura).
3. **Relatório (não grava nada):**

   ```bash
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --apply
   ```

   O comando lê a tentativa retida, o pagamento (ou a order) **direto no Mercado Pago**, a assinatura, a diferença devida agora e, no cartão, **o preço atual da assinatura no Mercado Pago** comparado com o que o banco diz que a renovação cobra (`price.mismatch`). Imprime um JSON com `verdict` (`ready` ou `blocked`), o motivo e a `fingerprint` (impressão digital do estado). `--dry-run` força o relatório mesmo com `--confirm`.
   - `ready` no `--apply`: o pagamento está aprovado, o upgrade ainda vale e o valor cobre a diferença. Siga para o passo 4.
   - `blocked` no `--apply` (valor menor, upgrade que não vale mais, pagamento não aprovado): **estorne** no painel do Mercado Pago (Atividade → o pagamento ou a order → **Devolver**, valor total), espere constar como estornado e vá para o passo 5.
4. **Aplicar o Pro:** rode de novo com a impressão digital do relatório:

   ```bash
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --apply --confirm <FINGERPRINT>
   ```

   Tudo roda numa transação só da conta (com até 120 s, o Mercado Pago dentro dela). O comando relê tudo; se a impressão digital mudou (a pessoa trocou de plano, pagou outro Pix, o pagamento ou o preço mudou), **aborta sem gravar** e pede um novo relatório. Senão, no cartão, reajusta a assinatura do Mercado Pago para R$ 199,90 anual **antes** de aplicar o Pro. Saída `"done": true` = aplicado, e a conta está liberada. Se algo falhar **depois** do reajuste, o comando **não desfaz nada sozinho**: sai com `ESTADO INCONSISTENTE: rode --dry-run`. Rode o relatório; ele mostra o descompasso (`price.mismatch`) e o `--apply` fica bloqueado até o passo 6.
5. **Liberar depois do estorno:**

   ```bash
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --refund-release
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --refund-release --confirm <FINGERPRINT>
   ```

   O primeiro só relata e fica `blocked` enquanto o pagamento não consta como estornado (ou cancelado/recusado/vencido) no Mercado Pago, ou enquanto o preço da assinatura no Mercado Pago não bate com o banco (`price.mismatch`: rode o passo 6 antes). O segundo marca a tentativa como recusada: a conta volta a ver a oferta (se ainda valer) e pode pagar de novo. Avise a pessoa pelo e-mail de suporte do que foi feito.

6. **Preço da assinatura fora do banco (`price.mismatch: true`):** depois de um `ESTADO INCONSISTENTE`, ou se o relatório mostrar o descompasso por qualquer motivo:

   ```bash
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --fix-price
   npm run billing:settle-upgrade -w @fincontrol/api -- --user <USER_ID> --fix-price --confirm <FINGERPRINT>
   ```

   O comando alinha o preço da assinatura no Mercado Pago ao que o banco diz que a próxima renovação cobra (a troca agendada, `pending_plan`/`pending_cycle`, se houver; senão o plano e o ciclo de agora). Se a pessoa trocar de plano no meio, a impressão digital muda e ele aborta. Depois, volte ao passo 3.

Saída do comando: `0` = pronto (ou feito), `1` = bloqueado (veja `reason`), `2` = erro (argumento, variável faltando, Mercado Pago ou banco fora, ou `ESTADO INCONSISTENTE`).

**Nunca:**
- acertar à mão com SQL ou `curl` (o comando é o único caminho: ele relê sob a trava e confere a impressão digital);
- rodar o `--confirm` com uma impressão digital antiga ou copiada de outra conta (rode o relatório de novo);
- apagar as linhas `upgrade-held:…` ou `upgrade-applied:…` de `billing_events`: elas impedem que um aviso atrasado aplique o mesmo pagamento de novo (ficam como histórico);
- aplicar o Pro **e** estornar o mesmo pagamento;
- liberar a conta (`--refund-release --confirm`) antes de o estorno constar no Mercado Pago (o comando também barra);
- mexer em `current_period_end` (o upgrade não muda o vencimento) ou no preço da assinatura direto no painel: o preço só muda pelo `--apply` ou pelo `--fix-price`, que seguem o banco (com uma troca agendada no meio, o preço certo é o dela);
- ignorar um `ESTADO INCONSISTENTE`: rode o relatório na hora e resolva com `--fix-price` antes de qualquer outra coisa;
- versionar o `.env.settle` ou colar o token do Mercado Pago, a URL do banco, o e-mail ou qualquer dado do cartão no chat, em issue ou em log.

### Cobrança de uma assinatura que sobrou (`charge_held`)

Se a resposta da criação se perde, a assinatura pode existir no Mercado Pago sem estar em nenhuma conta. A API a recupera ou cancela na tentativa seguinte, no aviso e na rotina diária (`strays` na resposta do cron). Se ela já tiver cobrado, a cobrança vai para `billing_events` (`id` = `charge-held:<cobrança>`, `resource_id` = `<conta>:<assinatura>`), e o log diz "estornar pelo painel". Uma cobrança que já deu acesso (`charge-applied:<cobrança>`) não entra aqui; se ela entrou antes (chegou durante uma exclusão de conta que falhou), a linha `charge-held` sai quando a cobrança é aplicada. O log antigo continua dizendo "estornar pelo painel", e um log novo o corrige: "cobrança aplicada e retirada da lista de estorno: não estornar". As duas gravações usam a mesma trava por cobrança: nunca há `charge-applied` e `charge-held` da mesma.

**Não estornar se existir `charge-applied:<cobrança>`**: a pessoa recebeu o acesso por ela. Conferir sempre antes, também quando o pedido de estorno vier do log e não da lista.

**O registro é feito** pelo aviso da cobrança (`subscription_authorized_payment`) e por quem cancela a sobra (a tentativa seguinte, o aviso ou a rotina diária), que lê as cobranças dela logo depois. Se a API cair ou a leitura falhar nesse meio, a rotina diária registra: a API anota o que cancela na linha `preapproval-canceled:<assinatura>` (tipo `preapproval_canceled`, `resource_id` = `<conta>:<assinatura>`), e a rotina, depois de cancelar as vivas e por até 60 s, relê as cobranças das anotadas nas últimas 48 h que não estão mais ligadas a nenhuma conta, começando pela que espera há mais tempo (`processed_at` = a última releitura). A anotação vem **antes** do cancelamento, num commit próprio, nas sobras, na troca do cartão pelo Pix e na exclusão da conta. Quando a pessoa cancela no Perfil, ela vem **depois**, na mesma transação que grava o cancelamento. Quando outra assinatura toma o lugar da anterior (também da pausada), ela é gravada junto com a nova. A linha é só essa anotação: não quer dizer que há algo a estornar.

Abrir a assinatura no painel do Mercado Pago e procurar cobranças aprovadas só quando:

- o log "não foi possível registrar as cobranças dela" se repetir na rotina diária (conta em `strays.failed`), ou a rotina ficar mais de 48 h sem rodar. As anotadas (só leitura): `select resource_id, received_at from billing_events where type = 'preapproval_canceled' order by received_at desc;`

**Assinar de novo com uma assinatura anterior** (conta expirada esperando a primeira cobrança): a anterior só é cancelada depois de a nova estar gravada; com o cartão novo recusado, a pessoa continua com ela. Se esse cancelamento falhar (log "a assinatura nova vale, mas cancelar a anterior falhou"), o aviso ou a rotina diária a cancela, e o que ela cobrar nesse meio vai para `charge_held`. Uma anterior **pausada** não é tocada ao assinar; trocada pela nova, ela deixa de ser a da conta, e a rotina diária a cancela e registra o que ela cobrou sem dar acesso.

**Cobrança sem referência:** o log "cobrança aprovada que não bate com nenhuma conta ou preço" (com `chargeId` e `preapprovalId`) aparece quando a assinatura não traz a conta na referência, ou quando o valor não é o de nenhum plano. Nada é aplicado, cancelado nem registrado em `billing_events`: o log é o único rastro. Abrir a assinatura no painel, descobrir de quem é (pagador e valor) e decidir à mão entre estornar e liberar o plano; se for de outra integração da mesma conta do Mercado Pago, não mexer.

Cobrança de uma assinatura cuja referência é de uma conta desconhecida, ou que está ligada a outra conta, **não** vai para `charge_held` nem cancela nada: fica só o log "cobrança aprovada de uma assinatura que não é a da conta".

A busca feita ao assinar filtra pelo e-mail do pagador. Se a pessoa trocar de e-mail depois de uma resposta perdida, a sobra só é achada pelo aviso ou pela rotina diária, que olha todas as assinaturas.

1. Listar (só leitura): `select id, resource_id, received_at from billing_events where type = 'charge_held' order by received_at desc;`
2. Conferir que a cobrança não deu acesso (só leitura): `select id from billing_events where id = 'charge-applied:<cobrança>';`. Se voltar uma linha, **não estornar**.
3. No painel do Mercado Pago, abrir a assinatura: é a parte do `resource_id` **depois** dos dois-pontos (antes deles está a conta). Se ela ainda estiver viva (o cancelamento falhou), conferir que não é a de nenhuma conta: `select user_id from subscriptions where provider_ref = '<assinatura>';`. Zero linhas: cancelar no painel **antes** de estornar, senão ela cobra de novo. Com uma linha, ela é a assinatura em uso: não cancelar nem estornar, e avisar o Backend.
4. Estornar a cobrança.
5. Não apagar a linha: ela é o histórico. O `billing:settle-upgrade` não trata este caso (ele só acerta upgrade retido).

**Excluir a conta** cancela antes todas as assinaturas vivas dela: as achadas pela busca, a atual e as anotadas em `preapproval-canceled`. Com `subscribe-attempt`, a busca olha todas as assinaturas, sem o filtro de e-mail, para achar a sobra de quem trocou de e-mail; sem ele, busca pelo e-mail de hoje.

- **Sem nenhum rastro de cobrança**, a conta é excluída sem chamar o Mercado Pago. São rastros: assinatura ou Pix gravado em `subscriptions`, `subscribe-attempt:<conta>` (gravado antes de pedir a assinatura ao Mercado Pago), `pix-open`, `upgrade-open`, `preapproval-canceled` e `charge-held`.
- **Com rastro, e sem conseguir conferir ou cancelar todas** (Mercado Pago fora do ar): a resposta é 202, a conta fica bloqueada (401) e a rotina cancela e apaga quando ele voltar, tentando de novo a cada rodada (umas 12 h). Cada rodada tenta no máximo 25 exclusões pendentes (metade do lote de 50), primeiro as que a rotina nunca tentou e depois as que esperam há mais tempo: com mais de 25 na fila, as outras ficam para as rodadas seguintes. A assinatura já conferida como cancelada fica em `preapproval-closed:<assinatura>` e não é lida de novo. Os dados e o login só saem depois disso. Pendentes (só leitura): `select d.id, d.attempts, d.last_attempt_at from deleted_users d join profiles p on p.id = d.id;`. Se `attempts` passar de alguns dias, ver no log "não foi possível cancelar as assinaturas antes de apagar a conta" (traz o status e a assinatura) e cancelar no painel.
- **Se só faltou apagar os dados** (o login já saiu, linha `login-deleted:<conta>` em `billing_events`), a rotina termina sem chamar o Mercado Pago. A linha só é gravada se tudo foi conferido lá antes; sem as credenciais, ela não é gravada, e a rotina ainda confere.
- **Sem as credenciais do Mercado Pago**, a exclusão também espera se houver uma assinatura em vigor ou uma `preapproval-canceled` da conta sem `preapproval-closed`: não dá para conferir se ela foi mesmo cancelada.

`strays.unknown` maior que zero: há assinatura viva cuja referência não é de nenhuma conta deste banco. A rotina não a cancela; conferir no painel.

A varredura das vivas tem até 90 s por rodada. As com referência de conta vêm primeiro; se houver outras, estas ficam com o último quarto do tempo. Quando o tempo acaba (log "acabou o tempo para conferir as assinaturas vivas", conta em `strays.failed`), a rodada guarda a primeira que não viu em `sweep-cursor:known` ou `sweep-cursor:unreferenced` (tipo `sweep_cursor` em `billing_events`), e a seguinte continua dali. A linha some quando uma rodada vê todas. Não é preciso mexer nela.

## Pix anual: a order aberta de cada conta (`pix-open`)

A última order do Pix anual fica em `billing_events`: `id` = `pix-open:<conta>`, tipo `pix_open_<plano>`, `resource_id` = a order. Enquanto ela pode ser paga, ou foi paga e não aplicada, gerar o Pix de novo volta para ela em vez de criar outra.

Se a pessoa pagou e a API respondeu `held` (conta em cortesia, apagada, ou valor que não bate; o log diz qual), nenhum aviso vai aplicar o pagamento. Só o da cortesia fica registrado, em `pix-held:<order>`; o da conta apagada e o do valor que não bate só aparecem no log.

1. Estornar pelo painel do Mercado Pago. Com a order estornada, a conta volta a gerar Pix sozinha.
2. Se o acerto for liberar o plano à mão, sem estornar, apagar também a linha `pix-open:<conta>`, só se ela ainda apontar para a order resolvida: `delete from billing_events where id = 'pix-open:<conta>' and resource_id = '<order>';`. Sem apagar, a renovação no Pix continua respondendo `held`. Se o comando apagar zero linhas, não repetir sem a condição da order. Ver o que há: `select type, resource_id, received_at from billing_events where id = 'pix-open:<conta>';`. Outra order: a conta já gerou um Pix novo, não mexer nela. Nenhuma linha: já foi apagada, nada a fazer. A mesma order: o comando foi escrito com a conta ou a order erradas, conferir.
3. Não apagar `pix-held:<order>` nem `pix-applied:<order>`: elas impedem que um aviso atrasado aplique o mesmo pagamento.

**No lançamento, as orders de antes do `pix-open`:** com o `apps/api/.env.settle` preenchido como no `billing:settle-upgrade`:

1. `npm run billing:open-pix -w @fincontrol/api` só mostra as orders do Pix anual abertas nos últimos 30 dias que nenhuma conta aponta, e o que faria: `link` (a mais nova da conta, com menos de 30 minutos, vira o `pix-open`), `cancel` `unknown` (conta de outro banco: não mexe, conferir no painel) ou `deleting` (a exclusão da conta ainda não terminou e pode voltar atrás: não mexe; rodar de novo depois que a rotina terminar a exclusão). O esperado em produção é a lista vazia: o QR vence em 30 minutos e lá ainda não houve credenciais.
2. Conferida a lista, repetir com `-- --confirm <impressão>`. Se algo mudou desde o relatório, nada é feito. Só um roda por vez: com outro em andamento, o comando sai com o motivo em `reason` e não faz nada.
3. `failed` maior que zero: rodar de novo; se continuar, cancelar no painel.
4. `paid`: foi paga no meio, e o comando não a aplica nem estorna. Quem trata é o aviso do Mercado Pago. Conferir (só leitura): `select id from billing_events where id in ('pix-applied:<order>', 'pix-held:<order>');`
   - `pix-applied`: a pessoa recebeu o plano, nada a fazer.
   - `pix-held`: a conta é cortesia e o pagamento ficou **retido**, sem mudar o plano. Seguir os passos do `held`, acima.
   - Nenhuma linha: ver se a conta foi excluída, com o `userId` do relatório: `select d.id, p.id as perfil from deleted_users d left join profiles p on p.id = d.id where d.id = '<conta>';`. **Com linha** (terminada ou ainda pendente), nenhum aviso vai aplicar o Pix: **estornar pelo painel do Mercado Pago**, na order; se `perfil` vier preenchido, a exclusão ainda não terminou e pode voltar atrás: esperar e só estornar quando ele vier vazio. Se a linha sumir (voltou atrás), a conta existe de novo: ver o caso sem linha. O log é "Pix pago de uma conta apagada". **Sem linha**, o aviso ainda não chegou ou não foi aplicado: conferir de novo em alguns minutos e, se nada aparecer, procurar a order no log; sem outro aviso dela, estornar pelo painel.

## Sub-projeto 25: pagamento com Mercado Pago (2026-12-02, branch feat/pagamento-mercado-pago)

- **Spec e plano:** `docs/superpowers/specs/2026-12-02-fincontrol-sp25-pagamento-mercado-pago-design.md` (M1–M11) e `docs/superpowers/plans/2026-12-02-fincontrol-sp25-pagamento-mercado-pago.md`. Terceiro dos quatro sub-projetos da assinatura (backup → planos e acesso → **pagamento** → lançamento). São duas chaves diferentes: **`BILLING_ENFORCED` controla o acesso** (bloqueio por plano, teste, expiração e rotina diária) e também liga a **criação de pagamentos** (assinar no cartão e gerar Pix respondem 503 com ela desligada, mesmo com credenciais, CodeRabbit PR #49); **as credenciais do Mercado Pago (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`) ligam o pagamento em si** (sem elas, todas as rotas de pagamento respondem 503 e a web mostra "O pagamento está indisponível agora"). Trocar plano, cancelar, trocar o cartão e o aviso do Mercado Pago seguem com a chave desligada, para quem já paga. Em produção, a chave está **desligada**.
- **O que entrou na API:** estado `incomplete` (conta nova com a chave ligada espera o cartão; bloqueada na tela "Escolha seu plano"; apagada 30 dias depois da criação pela rotina diária); colunas da cobrança em `subscriptions` (forma de pagamento, id da assinatura ou da order, `card_last4`, fim do período, plano e ciclo agendados, cancelamento) e tabela `billing_events` (cada aviso processado uma vez), migration `20261203120000_pagamento_mercado_pago` (aditiva); tolerância de cobrança de 3 dias no plano efetivo; cliente próprio com `fetch` (`infra/mercadopago-client.ts`: `/preapproval`, `/authorized_payments`, Pix por `POST /v1/orders`) e conferência do `x-signature` (`infra/mercadopago-signature.ts`); módulo `modules/billing/` com `POST /billing/subscribe` (cartão, 7 dias de teste, primeira cobrança no 8º dia), `/billing/pix` (só anual), `/billing/change` (upgrade na hora, o resto na renovação), `/billing/cancel` e `/billing/card` — todas liberadas para conta bloqueada; `POST /api/v1/billing/webhook` público (fora do `requireAuth` e do rate limit), que confere a assinatura, nunca confia no corpo e lê o recurso no Mercado Pago sob `lockProfile`; excluir a conta cancela antes a assinatura (se o Mercado Pago não responder, a exclusão fica pendente para a rotina diária); `billing` no `GET /me/subscription`.
- **O que entrou na web (`features/subscription/`):** "Escolha seu plano" com o Card Payment Brick (`@mercadopago/sdk-react` 1.2.0, `card-form.tsx`, `lib/mercadopago.ts`) e o Pix anual com QR code e copia-e-cola (`pix-charge.tsx`); conta `incomplete` só vê essa tela e o "Sair"; Perfil → Assinatura (`subscription-panel.tsx`: forma de pagamento, final do cartão, próxima cobrança, o que está agendado, cancelar e trocar o cartão); faixa do Pix anual a 7 dias do fim (`pix-renewal-banner.tsx`); política de privacidade cita o Mercado Pago. Nenhum dado de cartão passa pela API além do `card_token` de uso único e dos 4 últimos dígitos.
- **CSP (`apps/web/vercel.json`):** ponto de partida da documentação — `script-src` com `sdk.mercadopago.com`, `www.mercadopago.com` e `http2.mlstatic.com`; `frame-src` e `connect-src` com `*.mercadopago.com` e `*.mercadolibre.com` (mais `api.mercadopago.com`); `img-src`/`font-src` com `http2.mlstatic.com`; no ensaio (E-006), `connect-src` ganhou `http2.mlstatic.com` (o arquivo de idioma do Card Payment Brick). **Aviso esperado no console:** "Executing inline script violates script-src", vindo de `sdk.mercadopago.com/js/v2`. O SDK injeta um script em linha cujo hash muda a cada carga, então nem hash fixo funciona, e `'unsafe-inline'` fica de fora de propósito. Esse aviso não impede o formulário do cartão de aparecer nem de gerar o token. **Ainda não é a final:** fecha-se lendo o console da prévia com as credenciais de teste (Task 11, Step 6, aberto).
- **Testes (última rodada):** shared 224, API 510, web 429; lint e typecheck verdes. E2E com `BILLING_ENFORCED=true` e sem Mercado Pago: **63 passaram, 6 pulados de propósito**. O `signUp` dos testes (`e2e/tests/helpers.ts`) simula o cartão cadastrado pelo banco (`startTrial` em `e2e/tests/subscription-db.ts`); com `keepIncomplete`, a conta fica aguardando pagamento. Teste novo em `planos.spec.ts` (360, 390 e 1440 px): a conta nova só vê a escolha do plano, sem rolagem lateral, o "Escolher Pro" mostra o aviso de indisponível e o "Sair" volta ao site.
- **Capturas** ("Escolha seu plano" com o cartão e com o Pix, Perfil → Assinatura e a faixa do Pix, a 360, 390 e 1440 px; o Pix e a assinatura com respostas falsas; o Brick só desenha com a chave pública de teste, então a captura do cartão mostra o quadro vazio até a prévia): `docs/equipe/capturas/sp25/` (fora do git).
- **Onde ficam as credenciais:** `.secrets/mercadopago.test.env` (fora do git, nunca no chat). Na Vercel, **prévias** da API com `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` e `MP_TEST_PAYER_EMAIL`, e prévias da web com `VITE_MP_PUBLIC_KEY`. **Produção sem nenhuma** até o lançamento.
- **Webhook no painel do Mercado Pago:** Webhooks → "Configurar notificações" → **Modo teste**, URL `https://<URL fixa da prévia da API no branch feat/pagamento-mercado-pago>/api/v1/billing/webhook`, eventos Pagamentos, Planos e assinaturas (`subscription_preapproval`, `subscription_authorized_payment`) e Order.
- **O que a documentação mudou na spec:** o Pix vai pela API de Orders (`/v1/orders`), não por `/v1/payments`, porque só ela aprova Pix de teste; a assinatura no sandbox exige comprador de teste dos dois lados, daí `MP_TEST_PAYER_EMAIL` (substitui o e-mail do pagador só no desenvolvimento e nas prévias); o cancelamento é enviado como `cancelled` e lido nas duas grafias. **Ponto de atenção:** a tolerância de cobrança de 3 dias mantém o acesso enquanto o Mercado Pago tenta de novo; depois disso a conta fica bloqueada, e a carência de 30 dias conta a partir daí.
- **Pendente:** Task 13 (migration em produção com aprovação do usuário e o ensaio de ponta a ponta no sandbox, critérios 9 e 10) e o fechamento da CSP na prévia — ambos dependem das credenciais de teste.
- **Para o lançamento:** credenciais de produção na Vercel (produção), URL de produção do webhook no painel, **apagar `MP_TEST_PAYER_EMAIL`** e só então ligar `BILLING_ENFORCED=true`. Até a chave ser ligada, ninguém consegue criar um pagamento, mesmo com as credenciais configuradas; ligada, o acesso passa a ser cobrado e os pagamentos abrem juntos. **No mesmo deploy (sub-projeto 26):** virar `BILLING_LIVE` para `true` em `apps/web/src/features/site/pricing.ts` (tira do site o aviso "Hoje todos os recursos estão liberados de graça") e trocar as `offers` do JSON-LD no `apps/web/index.html` pelas de `siteOffers(true)` (Essencial e Pro, mensal e anual); o `seo.test.ts` falha até as duas coisas baterem. Revisar também a resposta de "O FinControl é grátis?" no `faq-data.ts` e no `index.html`.

## Sub-projeto 24: planos e acesso (2026-12-02, branch feat/planos-e-acesso)

- **Spec e plano:** `docs/superpowers/specs/2026-12-02-fincontrol-sp24-planos-e-acesso-design.md` (P1–P12, critérios 1–9) e `docs/superpowers/plans/2026-12-02-fincontrol-sp24-planos-e-acesso.md`. Segundo dos quatro sub-projetos da assinatura (backup → **planos e acesso** → pagamento com Mercado Pago → lançamento). Ninguém é cobrado aqui; tudo fica atrás da chave `BILLING_ENFORCED`, **desligada em produção**.
- **O que entrou na API:** tabelas `subscriptions` (1:1 com o perfil: `trial`, `active`, `expired`, `courtesy`) e `trial_history` (hash SHA-256 do e-mail, P9), migration `20261202120000_planos_e_acesso` (contas existentes ganham `trial` com data nula, P12); função pura `effectivePlan` (`domain/plans.ts`, plano calculado na hora); `requireActive` (402 `subscription_expired`, menos `GET /me`, `DELETE /me`, `GET /me/subscription` e `GET /me/export`) e `requirePro` (402 `plan_required` em `/assistant`, `/assets`, `/net-worth`, `/debts`, `/loans`, `/banks` e no PDF/Excel dos relatórios) em `http/access.ts`; painel sem patrimônio fora do Pro (P6); `GET /me/subscription` e `GET /me/export` (os dados da conta em JSON, LGPD); rotina diária `/internal/cron/subscriptions` (expira e apaga contas `expired` há mais de 30 dias); porta `Notifier` (`infra/notifier.ts`), silenciosa até existir domínio (P5); comando de lançamento `apps/api/scripts/launch-billing.ts` (`modules/subscriptions/launch.ts`), em dry-run por padrão. Cortesia (P8) por `COURTESY_EMAILS`, marcada no primeiro acesso.
- **O que entrou na web (`features/subscription/`):** `useSubscription`/`useProLocked` (`GET /me/subscription`) e `ApiError.code` com `onPaymentRequired` (um 402 busca a assinatura de novo, e a tela troca sem recarregar); cadeado nos itens do Pro (menu do computador e folha "Mais"), com "(plano Pro)" para o leitor de tela; `ProOnly` nas rotas de empréstimos, dívidas, patrimônio e assistente, que no Essencial mostra a prévia (P7) com a contagem real do que está guardado e o "Fazer upgrade"; PDF e Excel dos relatórios com cadeado e a prévia num diálogo (o CSV continua no Essencial); tela `/planos` (Essencial R$ 10,99/mês ou R$ 109,90/ano, Pro R$ 19,99/mês ou R$ 199,90/ano, com "A assinatura pelo app chega em breve."); faixa "Teste do Pro: faltam N dias" no cabeçalho (só com a chave ligada); tela de bloqueio "Sua assinatura terminou" com a data e os dias até a exclusão, "Escolher plano", "Baixar meus dados" e "Excluir minha conta". Paridade conferida a 360, 390 e 1440 px.
- **Preços em dois lugares até o lançamento:** a tela `/planos` lê `features/subscription/app-plans.ts`; o site continua com `features/site/pricing.ts` (Grátis e Completo), porque a parte do site (Task 12) foi **adiada** para o sub-projeto do lançamento por decisão do usuário: o site só anuncia os planos pagos e o teste de 7 dias quando a cobrança existir. Nessa hora, juntar as duas listas numa só.
- **Testes (última rodada):** shared 221, API 430, web 414; lint e typecheck verdes. E2E com `BILLING_ENFORCED=true` (`e2e/playwright.config.ts`): **60 passaram, 6 pulados de propósito**; novo `e2e/tests/planos.spec.ts` (a 360, 390 e 1440 px: teste → Essencial com cadeado e prévia → Pro de volta com o bem guardado; conta bloqueada baixando os dados e excluindo a conta; a demo sempre Pro), com `e2e/tests/subscription-db.ts` trocando o plano direto no banco de teste. Com a chave ligada, cada conta do E2E precisa de e-mail único (P9 bloqueia o segundo teste do mesmo e-mail).
- **Capturas** (faixa do teste, cadeado no menu, prévia do patrimônio, prévia dos relatórios, planos e bloqueio, a 390 e 1440 px): `docs/equipe/capturas/sp24/` (fora do git).
- **Passos que pedem o usuário antes do merge:**
  1. aplicar a migration em produção: `cd apps/api && node --env-file=../../.secrets/api.production.env ../../node_modules/prisma/build/index.js migrate deploy`;
  2. na Vercel (projeto da API, produção): `BILLING_ENFORCED=false` e `COURTESY_EMAILS` com o e-mail do usuário e o da Juliana; nas prévias, `BILLING_ENFORCED=true`.
- **Cron novo:** `/api/v1/internal/cron/subscriptions`, todo dia às 09:00 e às 21:00 UTC (`apps/api/vercel.json`). Primeiro cancela as assinaturas sem conta no Mercado Pago (se houver credenciais) e termina as exclusões pendentes, mesmo com a chave desligada; expirar e apagar por idade só com ela ligada.
- **Para o sub-projeto D (lançamento):** escolher o horário do lançamento e rodar `cd apps/api && node --env-file=../../.secrets/api.production.env --import tsx scripts/launch-billing.ts --launch-at=<data e hora ISO>` (dry-run), conferir os números, rodar de novo com o **mesmo** `--launch-at` e `--apply` (obrigatório no `--apply`; repetir com o mesmo horário não muda nada) e só então ligar `BILLING_ENFORCED=true`. O comando dá 7 dias a partir do lançamento a todo `trial` sem data ou já vencido, marca a cortesia e reinicia a carência de quem já estava `expired` (para a rotina não apagar ninguém no primeiro dia).
- **Observações da revisão (tratar antes de ligar a chave):**
  1. A cortesia (`COURTESY_EMAILS`) confia no e-mail do token. As contas da lista já existem, e a **confirmação de e-mail do Supabase precisa continuar ligada**; sem ela, alguém poderia criar uma conta com um e-mail da lista e ganhar o Pro de cortesia.
  2. Hoje "Criar conta de verdade" na demo sai e cria **outra** conta (outro id). Se um dia a conversão passar a ser no mesmo id pelo Supabase, o perfil continuaria com `is_demo=true` e a limpeza das demos o apagaria em 7 dias: isso precisa ser tratado junto com essa mudança. A API já cobre essa conversão nas assinaturas (commit 77fc4f9, teste (d): demo convertida no mesmo id recebe 7 dias de teste).
- **O site não mudou neste sub-projeto:** continua com Grátis e Completo e com "Criar conta grátis". Com a chave desligada em produção, quem se cadastrar usa tudo, como hoje.

## Sub-projeto 23: backup diário criptografado do banco (2026-12-01/02, branch feat/backup-diario)

- **Spec e plano:** `docs/superpowers/specs/2026-12-01-fincontrol-sp23-backup-diario-design.md` (B1–B7, critérios 1–7) e `docs/superpowers/plans/2026-12-01-fincontrol-sp23-backup-diario.md`. Sem migration, sem API, sem web. Motivo: o Supabase gratuito não tem backup automático.
- **Onde fica:** repositório **privado** `GabrielBotelhoeng/fincontrol-backups` (criação aprovada pelo usuário). Este repositório público não recebe segredo, URL de banco, dump nem log de backup; aqui ficam só a spec, o plano e o passo a passo `docs/operacao/restaurar-backup.md`.
- **Workflows (GitHub Actions do privado):** `backup-diario` às 06:00 UTC (03:00 de Brasília): `supabase db dump` (roles, schema, data), `pg_dump` de verificação de `public` + `auth` e contagens do **mesmo instante** do banco (snapshot exportado), tudo num `.tar.gz` criptografado com `age`, publicado como asset da Release `backup-AAAA-MM-DD`; Releases com mais de 30 dias são apagadas. `teste-de-restauracao` aos domingos às 08:00 UTC: baixa a última cópia, descriptografa, restaura num Postgres 17 temporário e confere as contagens. `ensaio-restauracao` (manual): segue o passo a passo oficial num Supabase local do runner e confere contra o próprio `data.sql`. Falha em workflow agendado avisa o dono por e-mail.
- **Segredos e variáveis do privado:** `SUPABASE_DB_URL` (pooler de sessão, porta 5432), `AGE_KEY` (chave privada, só para o teste de restauração), variável `AGE_RECIPIENT` (chave pública). A chave privada também vai para o gerenciador de senhas do usuário (anotação "FinControl backup - chave age"); sem ela ninguém abre as cópias.
- **Execução real (2026-12-02):** backup verde (cópia de ~1 MB), teste de restauração verde (22 tabelas conferidas), ensaio verde (22 tabelas iguais às do `data.sql`); segunda execução no mesmo dia substituiu o arquivo; uma Release de teste `backup-2026-10-01` foi apagada com a tag; nenhuma URL, host do banco ou chave nos logs.
- **Achados na execução real:** a CLI do Supabase imprimia o host do pooler no log (agora o `backup.sh` esconde a saída dela e mascara URLs nos erros); `data.sql` e contagens eram lidos em momentos diferentes e um cadastro da demo no meio desencontrava os dois (agora contagens e `verificacao.dump` saem do mesmo snapshot, e o ensaio confere contra o `data.sql`); o restore oficial parava em `storage.buckets_vectors` (tabela de vetores do Storage, caso citado na documentação do Supabase), tirada pelo `scripts/ajustar-data-sql.sh`; a CLI fica fixa na 3.5.0 nos workflows (`latest` consulta a API sem token e já estourou o limite).
- **Testes locais (privado):** `bash tests/run.sh tests/<teste>.sh` roda num container com `psql` 17, `jq` e `age`, contra Postgres descartáveis nas portas 55432/55433 (nunca a 5435): comparador, contagens, backup (6 cenários: caminho feliz, banco inexistente, chave inválida, log da CLI, erro da CLI, cadastro no meio), restauração (íntegra, contagem adulterada, chave errada), publicação e limpeza, ajuste do `data.sql` e contagem do `data.sql`.
- **Revisão do CodeRabbit (PR #47, 2026-12-02):** `backup-diario` aceita `-f sufixo=<nome>` (cópia avulsa `backup-AAAA-MM-DD-<sufixo>`, que nunca substitui a do dia e fica fora da limpeza e dos testes; o passo a passo usa `pre-restauracao`); o comparador reprova arquivo ausente ou JSON inválido; o teste de restauração reprova qualquer erro do `pg_restore` fora de `scripts/pg-restore-esperados.txt` (hoje só `schema "public" already exists`, o único dos runs reais); o `ensaio-restauracao` roda também aos domingos às 09:00 UTC; o passo a passo separa o que roda no computador (`gh`, `git`) do que roda no container.
- **Pendência do usuário:** copiar `C:\Users\botel\chave-backup-fincontrol\chave-age.txt` para o gerenciador de senhas e depois apagar a pasta.

## Sub-projeto 21: faixas iguais em X e molduras realistas (2026-11-25/26, branch feat/site-faixas-e-molduras)

- **Spec e plano:** `docs/superpowers/specs/2026-11-25-fincontrol-sp21-faixas-e-molduras-design.md` (F1–F3, M1–M6, T1–T5). Sem migration, sem API. Pedido do usuário pela captura do celular: manter os objetos flutuando, as duas faixas no mesmo modelo da limão e celulares e iPad com cara de aparelho de verdade ("muito arredondados").
- **Faixas (F1–F3, `marquee.tsx`):** as duas usam as mesmas classes exportadas (`MARQUEE_STRIP_CLASS`, `MARQUEE_LABEL_CLASS`, `MARQUEE_DOT_CLASS`): fundo `#C8F24B`, texto escuro, mesma fonte, peso, tamanho e bolinhas; `back` só troca o sentido. A sombra leve vai num invólucro (`.site-marquee-shadow`, `drop-shadow`), porque a máscara do degradê das pontas cortaria um `box-shadow` (a `shadow-bar` antiga da limão nem aparecia); onde se cruzam, a da frente projeta a sombra sobre a de trás. No computador o X abriu de 3°/−2° para 5°/−4° (antes as duas nunca se separavam e, iguais, viravam uma faixa borrada) e a seção foi de `md:py-20` para `md:py-24`. No celular a geometria ficou (encontram-se na ponta esquerda), com a de trás 8 px mais baixa e **termos mais curtos** ("Sem planilha", "Comece grátis", "Dados no Brasil", "Contas em dia", "App no celular", "Tudo em reais"): com a letra do tamanho da da frente, os longos davam só 1 termo inteiro à vista a 360/390 px e o E2E de legibilidade do QA falhava.
- **Molduras (M1–M6, `device-frame.tsx`):** `PhoneFrame` como iPhone 17 Pro Max e `TabletFrame` como iPad Pro 11", tudo proporcional à largura da própria moldura (`@container` + `cqw`), de ~105 a ~330 px, sem raio em px. Celular: metal de titânio (`.device-metal`, gradiente com brilho diagonal) de 0,8 cqw + vidro preto de 2,2 cqw (borda total de 3 cqw, a do aparelho), cantos concêntricos 12,5/9,5 cqw (~80% do raio nominal, porque o canto circular do CSS parece mais redondo que o contínuo da Apple), Dynamic Island em cápsula (28,6% da tela, 126:37, com a lente) e 5 botões (Ação, volume, lateral e Controle da Câmera). iPad: bordas iguais de 4,8 cqw, cantos 6,5/1,7 cqw, câmera no centro da borda de cima e 3 botões. Botões, ilha e câmera são `aria-hidden` e sem toque. A prop `size` saiu (a seção do MacBook passa `sizes="120px"`). O `LaptopFrame` não mudou.
- **Desvio consciente (M3):** a captura do celular é uma janela de 390 × 844 sem barra de status; uma faixa de status de 5% da largura guarda a ilha sem cobrir o logo do app, e a tela fica 1,9% mais alta que a real.
- **Testes:** web 58 no `features/site` (novos: `device-frame.test.tsx` com a estrutura e a hidratação do HTML do servidor sem diferença; o mesmo modelo nas duas faixas no `hero-marquee.test.tsx`). E2E: 55 (49 passaram, 6 pulados de propósito); novos no `site.spec.ts`, a 360 e 1440 px: o estilo calculado igual nas duas faixas, e as molduras com raio, borda igual nos quatro lados e ilha nas proporções dos aparelhos. Numa primeira rodada, 12 testes do app falharam com a máquina quase sem memória (a demo não respondia a tempo); rodando de novo com memória, todos passaram.
- **Lighthouse no celular** (build servido localmente, porta 4190, `lighthouse@12 --form-factor=mobile`, Chromium do Playwright): **95, 95 e 97** (mediana 95), acessibilidade 100, boas práticas 100, SEO 100, FCP 1,2 s, LCP 1,9 s (a captura do herói, dentro da moldura nova), CLS 0, TBT 190–240 ms. A base `main` f595ea3, medida na mesma máquina e na mesma hora: 96, 95 e 97 (mediana 96), com FCP, LCP e CLS iguais. A diferença para os 99 do SP20 é da máquina carregada.
- **Capturas de antes e depois** (herói, herói com as faixas, faixas, recursos e MacBook, a 1440 e 390 px): `docs/equipe/capturas/sp21/antes/` e `docs/equipe/capturas/sp21/depois/` (fora do git). As de depois foram tiradas servindo o `dist` pelo próprio Playwright (o preview tinha sido encerrado por falta de memória).

## Sub-projeto 19: atualização do PWA (2026-11-25, branch feat/pwa-atualizacao)

- **Spec:** `docs/superpowers/specs/2026-11-25-fincontrol-sp19-pwa-atualizacao-design.md` (A1–A6, com o motivo de cada uma). Sem migration, sem API.
- **Causa (visto em produção):** com `injectRegister: 'script-defer'`, o `vite-plugin-pwa` não liga o `skipWaiting`/`clientsClaim` (só com `'auto'`), e o `registerSW.js` gerado só registra: o SW novo ficava em `waiting` até fechar todas as abas.
- **A1:** `workbox.skipWaiting` e `clientsClaim` no `vite.config.ts`; o `registerSW.js` continua em arquivo (CSP sem script embutido, registro fora da primeira pintura).
- **A2/A3 (`lib/pwa-update.ts`, ligado no início do `main.tsx`):** a troca de controlador (`controllerchange`) é versão nova, exceto a primeira instalação (página aberta sem controlador e sem registro ativo; a recarga forçada, com SW ativo, conta como versão nova). Procura `registration.update()` ao voltar para a aba e a cada 60 min; sem conexão, falha em silêncio. O aviso é `app/update-notice.tsx` (`toast.custom` do sonner, id único, sem prazo): "Nova versão disponível", **Atualizar** (só `location.reload()`) e fechar. Nada recarrega sozinho; vale no app e no site público. A região do `Toaster` passou a se chamar "Avisos".
- **A4:** o `vite:preloadError` (o Vite dispara em qualquer `import()` que falha) mostra o mesmo aviso, sem impedir o erro; as rotas de topo têm `errorElement` (`app/route-error-page.tsx`, "Não deu para abrir esta tela", com Atualizar), no lugar da tela em inglês do React Router. Se o próprio boot falha (nada montado), o `main.tsx` recarrega **uma vez**, com a trava `fincontrol-recarga-versao` no `sessionStorage`, tirada pelo `AppReady` do `boot.tsx`.
- **A5/A6:** nenhum `caches.delete`, `unregister` ou limpeza de armazenamento (a sessão `sb-…-auth-token` fica); o aviso tem `role="status"`, não puxa o foco (Alt+T leva aos avisos), anel de foco do DESIGN.md; o sonner já desliga a animação com `prefers-reduced-motion`.
- **Testes:** 389 na web (novos: `lib/pwa-update.test.ts`, `app/update-notice.test.tsx`, `app/route-error-page.test.tsx`). E2E: 49 passaram e 6 pulados de propósito; novo `e2e/tests/pwa-atualizacao.spec.ts`, com o SW liberado só nele: na `/` o SW controla sem aviso na primeira instalação; o `dist/sw.js` ganha outra revisão (um ouvinte que responde "nova") e a volta à aba mostra o aviso, com o SW novo já controlando; na `/entrar`, o e-mail digitado e o foco ficam até o clique, e Atualizar recarrega sob o SW novo, sem aviso depois e com o `localStorage` igual; o pedaço da privacidade em 404 mostra o aviso e a tela de erro; o boot em 404 recarrega uma vez só. O arquivo original do `sw.js` volta depois de cada teste.
- **Lighthouse no celular** (`lighthouse@12 --form-factor=mobile`, build servida localmente, Chromium do Playwright): SP19 **96, 94 e 95** (mediana 95), acessibilidade, boas práticas e SEO 100, CLS 0, LCP 1,9 s. A base `main` f595ea3, medida na mesma hora e alternando: **95, 96 e 88** (mediana 95). A máquina estava carregada (TBT 200–450 ms nas duas, contra 110–130 ms na medição do sub-projeto 20); o código não mudou o resultado. Pacote de entrada +394 B gzip, JS total +794 B gzip.
- **Pendência:** repetir o Lighthouse com a máquina livre (ou na prévia da Vercel) para confirmar os 99. Em produção, no primeiro deploy, duas coisas são separadas: o service worker novo é baixado e assume sozinho (`skipWaiting` + `clientsClaim`), mesmo com abas abertas, sem ninguém fechar nada; mas uma aba já aberta continua com o JS antigo, que não tem o observador, e por isso não mostra o aviso. Ela passa a ter o aviso quando carregar o código novo (numa recarga ou abrindo de novo), e daí em diante as trocas são pelo aviso.

## Sub-projeto 20: adicionais visuais no site (2026-11-25, branch feat/site-adicionais-visuais)

- **Spec e plano:** `docs/superpowers/specs/2026-11-25-fincontrol-sp20-site-adicionais-visuais-design.md` (V1–V10, T1–T6). Sem migration, sem API. Pedido do usuário pelas capturas do celular: elementos flutuando no herói e nos vãos, uma segunda faixa em X e a base do MacBook visível, com um iPad.
- **Camada flutuante (V1–V4, `features/site/floating-backdrop.tsx`):** blobs (gradiente radial, alfa até 0,25), moedas (o "R$" vem do CSS, sem texto no DOM), ícones do app em `IconTile` e mini-cartões de lançamento, `aria-hidden` e `pointer-events: none`, atrás do conteúdo (`-z-10` em seções `relative isolate`), no herói, em Como funciona, nos Recursos e em No celular (`BACKDROPS`). Até 8 por área no computador e 4 no celular (menores, opacidade 0,7, sempre nas bordas, fora do texto). Cada um flutua em CSS (`site-drift-a/b/c`, só `translate`/`rotate`, 6 a 14 s, atrasos diferentes) e pausa fora da tela (`IntersectionObserver` grava `data-offscreen` direto no DOM). No computador, paralaxe leve em duas profundidades (`useScroll` + `useTransform`, só monta no computador). Com `prefers-reduced-motion`, tudo parado. `useIsDesktop` saiu de `features.tsx` para `use-is-desktop.ts`.
- **HTML estático (V9):** a camada vem **vazia** no HTML gerado e os elementos entram depois (hoje, quando a seção chega perto da tela; veja os ajustes abaixo), numa transição do React, com um fade de opacidade (`site-backdrop-in`). Com todos no HTML, o LCP ia de 1,7 para 1,9 s e o FCP de 1,1 para 1,2 s (HTML +2,1 KB gzip); assim, voltam aos da base. Como tudo é absoluto, CLS 0 e a hidratação vê o mesmo HTML (teste com `renderToString`).
- **Faixa em X (V5, `marquee.tsx`):** a verde-folha (`--primary` com texto claro, 5,3:1) cruza por trás da limão, com a inclinação oposta (7° no celular, 3° no computador), indo para a direita (`site-marquee-track-back`, 46 s, `reverse`) e com termos próprios (`MARQUEE_BACK_ITEMS`). Cada faixa é lida uma vez (a cópia do laço é `aria-hidden`); as duas param com o mouse na seção (`.site-marquees:hover`) e com movimento reduzido; a seção corta o excesso (sem rolagem horizontal a 360 px). No celular o cruzamento fica à esquerda, para o texto de trás aparecer.
- **Vãos (V6):** onde duas seções sem fundo se encontram (faixa/Como funciona/Recursos e Seus dados/Planos/Perguntas), cada lado foi de `py-28` para `py-20` no computador e de `py-20` para `py-14` no celular (vão de 224 para 160 px no computador e de 160 para 112 px no celular); os elementos flutuantes ocupam o que sobra.
- **MacBook e iPad (V7, V8, `device-frame.tsx` e `mobile-app.tsx`):** a tampa com borda escura, câmera e sombra mais marcada; a base em alumínio mais alta, com a reentrância da frente, borda `#7F8576` (acima de 3:1 contra o fundo; a `#9EA396` da spec dava ~2,3:1) e a sombra no chão (gradiente radial, sem `blur`). `TabletFrame` novo com a captura real `painel-tablet.webp` (820×1180, 2x, no `site-capturas.spec.ts`: `SITE_CAPTURES=1 npm run test:e2e -- site-capturas -g tablet`; o `site:images` reduz o `-tablet` a 560 px e mantém a `og-image` quando ela não é refeita), `loading="lazy"` com `width`/`height`. Composição: iPad à esquerda na frente, notebook ao fundo e os dois celulares à direita, com paralaxe em três profundidades; a 360 px nada é cortado.
- **Complemento do Orquestrador (referências spell.sh):** as pontas das duas faixas somem num degradê (`mask-image`, como o `fade` do Marquee) e uma coluna estreita de avisos sobe devagar ao lado do título de Como funciona ("Conta de luz vence amanhã", "Meta de viagem em 60%", "Salário + R$ 5.070,00", "Fatura fecha em 3 dias"), como o "Vertical Scroll": só no computador, lista duplicada `aria-hidden`, só `transform`, pontas em degradê, parada com movimento reduzido e fora da tela. O texto destacado no "sob controle." ficou como estava: o herói nasce do HTML estático e não anima (sub-projeto 18, E4), e o destaque quebra linha com `box-decoration-break`. Nada de WebGL nem 3D.
- **Medições (build de produção servido localmente, porta 4190, `lighthouse@12 --form-factor=mobile`, Chromium do Playwright):** **99, 99 e 99**, acessibilidade 100, boas práticas 100, SEO 100; FCP 1,1 s, LCP 1,7 s (a captura do herói), CLS 0, TBT 110–130 ms. A base `main` 08b96f8, medida na mesma máquina e na mesma hora: 99, 99 e 98, FCP 1,1 s, LCP 1,7 s.
- **Ajustes do QA e do Reviewer (mesma branch):** o herói ganhou mais presença (8 elementos no computador, ícones de 56 px e moedas de 67 px, `big`, e uma mancha tangerina mais forte atrás do celular, `clear`, alfa até 0,45 por nunca ficar atrás de texto; no celular, 4 de ~45–50 px nas laterais, opacidade 0,9). Nos Recursos, no computador, o título foi para a coluna da esquerda e o celular preso começa ao lado dele (sem o vão de ~600×350 px). No celular, as faixas não cruzam no meio (numa tela de 360 px isso esconde o texto de trás): elas se encontram na ponta esquerda e se afastam 68 px no centro (−3° e 9°, textos um pouco menores); o E2E amostra 10 instantes e exige a mediana de 2 termos inteiros à vista em cada faixa a 360 e 390 px. O fundo agora monta quando a seção chega a 200 px da tela (`IntersectionObserver`), não mais no quadro seguinte: o de baixo da dobra não pesa na carga, e um teste intermitente da web (`home-gate`) deixou de falhar por lentidão. O E2E `site-estatico` confere que o HTML gerado da `/` tem os `[data-backdrop]` vazios e que os elementos entram depois sem erro e sem trocar os nós (V9 e V7 atualizados na spec). Lighthouse no celular depois disso: 97, 99 e 99 (mediana 99), acessibilidade 100, CLS 0, LCP 1,7 s. Capturas em `docs/equipe/capturas/sp20/depois2/` (1440, 390 e 360 px; o vão é uma foto comum da tela, porque o `fullPage` do Playwright estica a janela e muda o que depende de `vh` nos recursos).
- **Capturas de antes e depois** (herói com a faixa, o vão de Como funciona até Recursos e a seção do MacBook, a 1440 e a 390 px): `docs/equipe/capturas/sp20/antes/` e `docs/equipe/capturas/sp20/depois/` (fora do git). Nas fotos a 390 px o cabeçalho fixo aparece no meio da página (efeito do `fullPage`).
- **Testes:** 364 na web (novos: `floating-backdrop.test.tsx`, `floating-backdrop-reduced.test.tsx`, as duas faixas no `hero-marquee.test.tsx`) e 39 E2E com 6 pulados de propósito (novo no `site.spec.ts`: as faixas em sentidos opostos, o fundo `aria-hidden` e sem toque e só `transform`/`opacity` animados; o de movimento reduzido confere as quatro listas e o fundo parados).
- **Pendência (fora do escopo):** na captura do tablet, o painel a 820 px mostra o título "Comprometimento de renda" passando por baixo do ícone do cartão (layout do app nessa largura). Para o usuário (opcional): `/review-animations`.


## Sub-projeto 18: SEO do site (2026-11-25, branch feat/seo-site)

- **Spec e plano:** `docs/superpowers/specs/2026-11-24-fincontrol-sp18-seo-design.md` (E1–E12) e `docs/superpowers/plans/2026-11-24-fincontrol-sp18-seo.md` (T1–T6). Sem migration, sem API.
- **HTML estático (E1, E6):** no fim do `vite build`, o plugin `fincontrol-prerender` (`vite.config.ts`) chama `scripts/prerender.mjs`, que faz o build SSR de `src/prerender.tsx` e gera `dist/index.html`, `dist/privacidade/index.html` e `dist/termos/index.html` com a mesma árvore do navegador (providers e rotas, `react-dom/static` + roteador estático, sem script de hidratação embutido). Cada página tem título, descrição, canonical, `og:*` e `twitter:*` próprios, de uma tabela só (`src/lib/public-head.ts`, também usada no cliente ao navegar); o JSON-LD só na home. O plugin roda antes do PWA (`closeBundleOrder: 'post'`), então o precache leva o HTML final.
- **Casca do app e 404 (E2, E5, E7):** `dist/app.html` (vazio, `noindex`) atende a `/entrar` e as 19 rotas privadas pelos rewrites do `vercel.json`; o resto cai no `dist/404.html` (HTML puro, `noindex`, link para o início) com status 404. O teste `src/app/vercel-routes.test.ts` compara as rotas do `routes.tsx` com os rewrites. O `vite preview` imita a Vercel (`previewLikeVercel`), para o E2E e o Lighthouse locais verem o mesmo que a produção. PWA: `navigateFallback: '/app.html'`, sem fallback para `/`, `/privacidade`, `/termos` e `/api/`.
- **Sem piscar (E3):** o `public/theme-init.js` marca `data-boot="static"` só no caminho da página gerada (meta `fincontrol-prerendered`) e, na `/`, sem sessão guardada, fora do app instalado e sem retorno de login (`AUTH_RETURN_PARAMS`); senão `data-boot="app"`, e um `<style>` no `index.html` esconde o conteúdo gerado desde o primeiro quadro. O E2E confere quadro a quadro (MutationObserver + rAF) que o site não aparece com sessão, no app instalado e no retorno de login.
- **Hidratação:** o `main.tsx` ficou mínimo (CSS e a decisão); o app (`src/boot.tsx`) é importado depois da primeira pintura quando o HTML estático vale, e na hora nos outros casos (com modulepreload pelo `theme-init.js`). Antes de hidratar, o `boot.tsx` carrega o pedaço da página (`preloadable`, `src/lib/preloadable.ts`): com o pedaço em `lazy` ainda a caminho, a conferência da sessão fazia o React descartar o HTML do servidor e redesenhar do zero, sem erro no console (o E2E agora confere que os nós são os mesmos). Um toque num botão antes da hidratação fica guardado e é repetido. No build e na hidratação, o movimento reduzido e a largura não entram (`useSiteReducedMotion`, `getServerSnapshot` da seção de recursos): o HTML é um só. `data-app-ready` no `<html>` marca o app pronto (os E2E esperam por ela).
- **Animações (E4):** o que vem do HTML aparece visível; depois da hidratação, só o que está abaixo da dobra se esconde (no `useLayoutEffect`) e entra ao aparecer; o herói não anima e o saldo já vem no valor final.
- **JSON-LD e sitemap (E7, E8):** só a oferta Grátis (R$ 0); o sitemap sem a `/entrar`.
- **Login e zod (E9, E10):** `@supabase/auth-js` 2.119.0 no lugar do `@supabase/supabase-js` na web (`features/auth/client.ts`), com a mesma chave `sb-<ref>-auth-token`, os mesmos cabeçalhos e opções (teste e E2E). A entrada não carrega mais o zod: `lib/env.ts` valida sem ele, e `lib/format.ts` importa de `@fincontrol/shared/money` (novo subcaminho no `exports` do shared).
- **Medições:** Lighthouse no celular (`lighthouse@12 --form-factor=mobile`, build de produção servido localmente na porta 4180, Chromium do Playwright): **99, 99 e 99** (antes 85), acessibilidade 96, boas práticas 100, SEO 100; FCP 1,1 s, LCP 1,7 s, CLS 0. JS que o app logado carrega no painel (entrada, montagem, casca e painel, com as importações estáticas): **343,1 KB gzip contra 368,4 KB** na base cbb7ad5, medido do mesmo jeito nos dois builds.
- **Desvios da spec:** o prerender roda como plugin no `closeBundle` (que chama o `scripts/prerender.mjs`), não como passo separado depois do build, para o precache sair certo; a decisão `hydrateRoot`/`createRoot` foi do `main.tsx` para o `boot.tsx`; além do `data-prerendered-route` no `#root`, uma meta no `<head>` (o `theme-init.js` roda antes de o `#root` existir); a hidratação começa depois da primeira pintura (o site fica visível antes e responde um pouco depois; o toque fica guardado); `lib/env.ts` também saiu do zod e passou a exigir http/https.
- **Revisão (Reviewer e QA):** E1–E12 aprovados. Ajustes em `ad0f4bc`: o "2 meses grátis" com contraste suficiente (acessibilidade do Lighthouse de 96 para **100**), a casca `app.html` sem canonical e sem `og:*`/`twitter:*`, todos os toques antes da hidratação guardados e repetidos na ordem (`src/lib/held-clicks.ts`) e o teste de paridade da regex da chave de sessão (`SESSION_KEY_PATTERN`) com o `theme-init.js`.
- **CodeRabbit (PR #40):** `16415d7`: o HTML estático fica na tela se o pedaço da página não carregar, e só hidrata depois de carregar (`retrying` e o `preloadable` sem reaproveitar a promessa rejeitada); `trim` nas URLs do `lib/env.ts`; `navigateFallbackAllowlist` só com as rotas do app, derivadas do `vercel.json` (`src/app/app-route-patterns.ts`). `7ad93d9`: novas tentativas com espera crescente e limitada (1 a 30 s, uns 2 min), acordadas pelo `online`, pela volta à aba e pelo toque, sem depender da conexão mudar; se desistir, o toque num botão recarrega a página (nenhum toque fica preso); a allowlist do Workbox aceita query (`/lancamentos?novo=1`, atalho do manifest). `3b094a9`: os parâmetros das rotas offline sem aceitar `?` (`/cartoes/?x=1` recebe o 404).
- **Prévia da Vercel (DevOps, `vercel curl` autenticado):** `/privacidade` e `/termos` 200 com o HTML gerado e a cabeça própria, sem barra no fim; `/nao-existe` **404** com `noindex`; `/lancamentos` e `/entrar` 200 com a casca `noindex`; CSP e `X-Frame-Options` em todas, inclusive no 404. Toda resposta da prévia leva `X-Robots-Tag: noindex` (padrão da Vercel em prévia): conferir em produção que ele não aparece nas páginas públicas.
- **Testes:** 355 na web, 221 no shared, 385 na API, e 38 E2E com 5 pulados de propósito (novo: `e2e/tests/site-estatico.spec.ts`). Lighthouse no celular depois dos ajustes: 99, 100, 100, 100. JS do app logado: 219 KB gzip (245 KB no sub-projeto 17). CI verde no PR #40.
- **Pendências:** teste intermitente da API no CI (`debts.test.ts`, "cancelar o acordo enquanto uma parcela é paga", 422 em vez de 200/404), registrado como E-002 para o Backend; não tem relação com este sub-projeto. Fora do escopo (E12): Search Console, domínio próprio, páginas de conteúdo e o aviso de nova versão do PWA (sub-projeto 19).

## Sub-projeto 17: site de apresentação (2026-11-24, branch feat/site-apresentacao)

- **Spec e plano:** `docs/superpowers/specs/2026-11-24-fincontrol-sp17-site-apresentacao-design.md` (S1–S14) e `docs/superpowers/plans/2026-11-24-fincontrol-sp17-site-apresentacao.md` (T1–T9). Sem migration, sem API.
- **Entregue:** a `/` passa por um portão (`app/home-gate.tsx`): com sessão, o painel; sem sessão, o site (no app instalado, a entrada); as outras rotas sem sessão continuam indo para `/entrar`. O início da demo saiu da entrada para `features/auth/use-start-demo.ts`, usado pela entrada e pelo site. O site (`features/site/`) tem cabeçalho fixo, herói com o celular em CSS, a captura do painel e o cartão limão do saldo "saltando" da tela e contando, a faixa limão rolante, "Como funciona", recursos com a tela presa trocando no scroll (no celular, cartões), "No celular, como app", "Seus dados", planos com a chave Mensal/Anual, perguntas em acordeão, chamada final e rodapé. Sempre claro (`.site-root`), mesmo com o app no escuro.
- **Preços provisórios** num arquivo só (`features/site/pricing.ts`): Grátis e Completo a R$ 9,90 por mês ou R$ 99,00 por ano, com o selo "Preços de lançamento, provisórios" e "Hoje todos os recursos estão liberados de graça". Nenhuma cobrança; os botões abrem a demo. O usuário decide os valores no fim do projeto.
- **Animação:** Motion (`motion`, MIT) só no pedaço do site, com `LazyMotion` e os recursos (`domAnimation`) carregados depois do primeiro quadro; `MotionConfig reducedMotion="user"`. A faixa, os cartões flutuando e o indicador da chave são CSS (`transform`). O `h1` e o botão principal nunca começam invisíveis. Com `prefers-reduced-motion`, tudo aparece parado.
- **Imagens:** capturas reais da demo por `e2e/tests/site-capturas.spec.ts` (`SITE_CAPTURES=1 npm run test:e2e -- site-capturas`) e `npm run site:images -w @fincontrol/web` (WebP em `public/site/` e a `og-image.png`). A imagem de compartilhamento é composta em HTML no Chromium do E2E, com a Outfit de verdade. Nada de 3D nem de imagem gerada.
- **SEO:** título, descrição, canonical, Open Graph, Twitter Card e JSON-LD (`SoftwareApplication` com os preços e `FAQPage`) no `index.html`, conferidos contra `pricing.ts` e `faq-data.ts` por teste; `robots.txt` e `sitemap.xml`. As fotos do site ficam fora do cache do PWA (`globIgnores`).
- **Desvios da spec:** o componente dos planos é `plans.tsx` (não `pricing.tsx`, que colidiria com `pricing.ts` no import); a `og-image` é renderizada pelo Chromium (o `sharp` não lê woff2), e o `sharp` só comprime; na captura do assistente, só a configuração é simulada (a demo nunca libera o assistente), para mostrar a tela inicial verdadeira com as sugestões, sem resposta inventada; o indicador da chave é CSS, não `layoutId` (economiza o `domMax`).
- **Desempenho (Lighthouse no celular, critério 7):** a prévia pede o login da Vercel, então a medida foi no build de produção servido localmente (`lighthouse@12 --form-factor=mobile`, mediana de 3). Desempenho de 77 para **85** (no limite: oscila 84–85 com a carga da máquina), acessibilidade 96, boas práticas 100, SEO 100; FCP 2,6 s, LCP 3,8 s, CLS 0. O que mudou: o `public/theme-init.js` faz o preload da captura do herói e o `modulepreload` do pedaço do site só na `/` sem sessão (os nomes vêm de metas que um plugin do `vite.config.ts` escreve; nenhum script inline, a CSP não muda); `AppShell` e `LoginPage` em `lazy`; `srcset` 420/560/780 na captura; preload das fontes latinas; o portão desenha o site enquanto confere a sessão quando não há sessão guardada nem retorno de login na URL (`AUTH_RETURN_PARAMS`, a mesma lista no `theme-init.js`); as seções entram uma por quadro. Para ter folga: criar o cliente só com o `auth-js` e tirar o `zod` do caminho inicial (mexe fora do site, fica para depois).
- **Bundle:** o JS que o app logado carrega ficou em 245,2 KB gzip, 12,9 KB **menos** que a base (258,1 KB). O site tem 55,8 KB gzip num pedaço separado. O CSS global foi de 12,9 para 15,3 KB (o do site vai junto).
- **Revisão:** Reviewer (OpenCode): rolagem por âncora animada com movimento reduzido (`83cca98`) e o retorno do link de confirmação (`?token_hash=…&type=…`) desenhando o site antes do app (`df59f1c`). QA: E-001, botões escuros com o texto da cor do fundo, porque o `cn()` não faz merge de classes; virou a variante `dark` do `Button` (`86d1c7e`). CodeRabbit (PR #39): demo que falhava no seed depois do login anônimo (estado da demo numa store de módulo, `9463365`), recursos no celular que nunca revelavam (`cb59e43`), reset do erro da demo, paralaxe com movimento reduzido, imagem velha na og-image e teste de opacidade (`e74cb5f`), estado da demo limpo ao entrar com senha e início único das capturas (`6404eaa`). A 3ª rodada não teve achados.
- **Testes:** 299 na web (Testing Library) e 29 E2E, com 5 pulados de propósito (novo: `e2e/tests/site.spec.ts`, com o site a 360, 390 e 1440 px sem rolagem horizontal e com a opacidade de todos os títulos e cartões, a demo pelo herói, a `/` com sessão no painel, a chave dos planos, os botões escuros legíveis, a folga do cabeçalho e o `prefers-reduced-motion`). Shared e API sem mudança (221 e 385). CI verde no PR #39.
- **Para o usuário (opcional):** rodar `/review-animations` (a skill não roda pelo agente).

## Auditoria final (2026-11-20, branch fix/auditoria-final)

- **Relatório:** `docs/auditoria-final-2026-11-20.md` (quatro agentes: testes e E2E, valores e duplicações, banco, segurança). Nada crítico.
- **Migration:** `20261120120000_auditoria_final` (`deleted_users`, RLS e `REVOKE` na `_prisma_migrations`, sete índices de chaves estrangeiras). Aplicar em produção **antes do merge** com o comando do sub-projeto 11.
- **Corrigido:** data de pagamento de "Já está pago", mês duplicado e transação nas recorrências, crédito entre faturas, exclusão de conta (LGPD), cabeçalhos de segurança do site (CSP), limite do assistente, parcelas mínimas, calendário em 11 meses, valores com 4 casas no CSV, conta pagadora de cartão, variáveis da Vercel no bundle, XLSX.
- **Testes:** 221 no shared, 385 na API e 262 na web, além de 19 E2E. Revisão final por revisor novo e CodeRabbit (recorrência contada por período, anterior excluída, trava de perfil, exclusão que falha no Auth, crédito em fatura vazia, arredondamento do CSV, CSP).

## Sub-projeto 16: visual claro e colorido — no ar desde 2026-11-20 (PR #37)

- **Spec:** `docs/superpowers/specs/2026-11-20-fincontrol-sp16-visual-claro-design.md` (L1–L14) e o `DESIGN.md` reescrito ("Feira de manhã"). Sem migration.
- **Entregue:** o claro como padrão (o escuro continua no Perfil) com o verde-limão da marca e cores de apoio; o saldo num cartão limão e os cartões coloridos do painel; ícones de traço em quadrados da cor da categoria ou da conta (`IconTile`); a barra flutuante do celular com o "+" e a folha "Mais"; formulários em folha que sobe de baixo no celular; o valor grande e o tipo colorido no lançamento; o logo novo (o "F" com a seta de crescimento, a partir de uma referência do usuário), que também é o ícone do app; a entrada sem a arte dourada; o PDF e a planilha no verde da marca.
- **Pedidos no meio do caminho:** a pesquisa de paletas e ideias no navegador do usuário, o logo "nessa pegada" e a troca das ilustrações 3D, que ficaram com "cara de IA" (seção 6 da spec).
- **Testes:** 262 na web e 372 na API, além de 19 E2E (novo: a barra do celular a 360 px). As imagens do README foram refeitas.
- **Revisão final:** revisor novo e CodeRabbit (seção 7 da spec): a folha "Mais" que reabria no voltar e avançar, contornos no "pago" e no ícone escolhido, o foco no cartão limão e o lema da entrada no escuro.

## Sub-projeto 15: subcategorias — no ar desde 2026-11-20 (PR #36)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp15-subcategorias-design.md` (U1–U11).
- **Migration:** `20261119233139_subcategorias` (`categories.parent_id`, sem cascata, com índice e a checagem de não ser a própria principal), **aplicada em produção antes do merge** com o comando do sub-projeto 11 (pelo usuário: o classificador bloqueia o agente). Conferido em produção pela demo (Categorias, Lançamentos, Relatórios e 360 px).
- **Entregue:** `POST /categories/:id/subcategories`; renomear (só o nome) e excluir com o destino dos lançamentos (a categoria leva as subcategorias); o filtro `categoryId` inclui as subcategorias; `rollup.ts` (`subcategoryParents` e `foldIntoParents`) soma a subcategoria na principal no orçamento (limite só na principal), no gráfico do painel, nos relatórios (com `subcategories`, o detalhe), no PDF e na planilha; "Categoria" no CSV e no Excel é a principal, com a coluna "Subcategoria"; o assistente lista e busca as subcategorias; o calendário e as maiores despesas mostram "Categoria › Subcategoria"; na web, a árvore em Categorias, o seletor (`categoryOptions`), o rótulo na linha e o detalhe no relatório; na demo, Alimentação com Mercado, Restaurante e Delivery.
- **Testes:** 216 no shared, 372 na API e 254 na web, além de 18 E2E (novo: `e2e/tests/subcategorias.spec.ts`). Revisão do CodeRabbit na seção 5 da spec.

## Sub-projeto 14: tags nos relatórios, no PDF, no CSV e no Excel — no ar desde 2026-11-19 (PR #35)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp14-tags-relatorios-design.md` (H1–H8). Sem migration. Conferido em produção pela demo (tela, CSV, Excel, PDF e 360 px).
- **Entregue:** `expenseByTag` no relatório (despesas pagas por tag, com quantidade, participação, período anterior e variação; um lançamento com duas tags conta nas duas), o painel "Gastos por tag" em Relatórios (só com tags), a seção no PDF, a coluna "Tags" no fim do CSV e depois de "Categoria" no Excel, e a aba "Por tag" na planilha. Em Categorias, a contagem de cada tag foi para baixo do nome (a 360 px, "42 lançamentos" quebrava em duas linhas).
- **Testes:** 213 no shared, 358 na API e 247 na web, além de 17 E2E (o dos relatórios da demo confere "#passeios" e a coluna do CSV).

## Sub-projeto 13: tags nos lançamentos — no ar desde 2026-11-19 (PR #34)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp13-tags-design.md` (T1–T9).
- **Migration:** `20261119185515_tags` (coluna `tags` em `transactions` e `recurrences`, não nula, com até 10), **aplicada em produção em 2026-11-19, antes do merge**, com o comando do sub-projeto 11 (rodado pelo usuário: o classificador bloqueia o agente). Conferido em produção pela demo a 1440 e 360 px.
- **Entregue:** tags no lançamento (normalizadas: minúsculas, sem "#", sem repetidas), nas parcelas do cartão e no modelo da recorrência; `?tag=` na lista; `GET /tags`, `PATCH /tags/:name` (renomear ou juntar) e `DELETE /tags/:name`; o campo "Tags (opcional)" no formulário, as tags na linha do lançamento, o filtro em Lançamentos e a seção Tags em Categorias; o assistente busca por tag e recebe os nomes das tags no prompt (a política de privacidade cita as tags); na demo, a tag "passeios" em Restaurante, Cinema e Lazer (T10).
- **Revisão final:** seção 6 da spec (sessão nova e CodeRabbit). Corrigidos o filtro só por tag sem resultado, o seletor que sumia com o filtro ligado, a barra de filtros espremida numa tela média, o campo de tags que apagava a tag inválida e a mensagem do renomear. Mantidos como limites (seção 5): as ocorrências já pagas depois desta em "esta e as próximas" e a corrida entre trocar a tag e criar ocorrências.
- **Testes:** 213 no shared, 357 na API e 246 na web, além de 17 E2E (novo: `e2e/tests/tags.spec.ts`).

## Sub-projeto 12: primeiros passos — no ar desde 2026-11-19 (PR #33)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp12-primeiros-passos-design.md` (G1–G6). Sem migration.
- **Entregue:** `GET /onboarding` (cada passo feito quando existe um registro dele) e o quadro "Primeiros passos" no topo do painel, só para contas reais: cadastrar uma conta, fazer o primeiro lançamento (ou importar o extrato), definir um limite e criar uma meta, com a barra de progresso. Some sozinho com tudo feito, e "Ocultar" fica lembrado no navegador. Contas passou a aceitar `?novo=1`.
- **Testes:** 209 no shared, 346 na API e 241 na web, além de 16 E2E (novo: `e2e/tests/primeiro-acesso.spec.ts`, a 360 px).

## Sub-projeto 11: patrimônio líquido — no ar desde 2026-11-19 (PR #32)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp11-patrimonio-design.md` (B1–B14).
- **Migration:** `20261119164547_patrimonio` (tabelas `assets` e `asset_valuations`, com RLS e a checagem do valor), **aplicada em produção em 2026-11-19, antes do merge**, com `cd apps/api && node --env-file=../../.secrets/api.production.env ../../node_modules/prisma/build/index.js migrate deploy` (funciona em PowerShell e bash). Conferido em produção pela demo a 1440 e 360 px.
- **Regra:** contas não arquivadas e sem cartão + crédito dos cartões pagos a mais + bens − dívidas (a dívida do cartão segue a R5). O valor de um bem numa data é o do registro mais recente até ela; antes do primeiro, 0.
- **Entregue:** `/assets` (bens com o histórico de valores), `GET /net-worth` (hoje e os 12 últimos meses), `netWorth` no resumo do painel, a página `/patrimonio` (menu do computador e Perfil) e a linha no painel, os bens e o patrimônio na ferramenta `saldos_e_dividas`, e na demo o "Carro" e a "Previdência privada". A política de privacidade passou a listar todos os dados guardados.
- **Reaproveitado:** `balancesAt` (saldos de várias datas numa leitura, em `reports.repository.ts`) e as peças dos gráficos em `components/ui/chart.tsx`.
- **Revisão final (revisor novo):** seção 8 da spec. Conta arquivada continua nos meses antes do arquivamento, o crédito de cartão pago a mais entra no patrimônio e a venda não pode ficar antes de um valor posterior.
- **Testes:** 209 no shared, 344 na API e 233 na web, além de 15 E2E (novo: `e2e/tests/patrimonio.spec.ts`; o de 360 px cobre `/patrimonio`).

## Atalhos no ícone do app (2026-11-19, branch feat/atalhos-pwa)

- `shortcuts` no manifest do PWA: "Novo lançamento" (`/lancamentos?novo=1`, que já abre o formulário), "Calendário de contas" e "Importar extrato".

## Sub-projeto 10: gastos que se repetem — no ar desde 2026-11-19 (PR #29)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp10-gastos-repetidos-design.md` (S1–S4). Sem migration.
- **Entregue:** `detectRepeatedSpending` (shared), `GET /repeated` e o bloco no Resumo do mês. A importação passou a dizer "Confira a categoria" quando sugere "Outros".

## Sub-projeto 9: importar extrato — no ar desde 2026-11-19 (PR #28)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp9-importar-extrato-design.md` (I1–I9). Sem migration.
- **Entregue:** `parseStatement` (OFX e CSV) em `packages/shared/src/statement.ts`, `POST /imports/preview` e `/imports/commit`, e a tela `/importar` (botão em Lançamentos). As categorias são sugeridas pelo histórico e por palavras-chave, e os repetidos começam desmarcados.
- **Testes:** 24 no shared, 4 na API e 3 na web; o de 360 px cobre `/importar`.

## Sub-projeto 8: calendário de contas e resumo do mês — no ar desde 2026-11-19 (PR #27)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp8-calendario-resumo-design.md` (K1–K4, M1–M3). Sem migration.
- **Entregue:** `GET /calendar` e `/calendario` (grade do mês, totais, pagar pelo calendário, faturas); `/resumo` (frases do mês a partir do relatório e do orçamento). Menu do computador, Perfil e link no "A pagar" do painel.
- **Testes:** 2 novos na API (`calendar.test.ts`) e 6 na web; o de 360 px cobre `/calendario` e `/resumo`.

## Sub-projeto 7: plano de quitação — no ar desde 2026-11-19 (PR #26)

- **Spec:** `docs/superpowers/specs/2026-11-19-fincontrol-sp7-plano-quitacao-design.md` (Q1–Q5). Sem migration.
- **Entregue:** `/dividas/plano` (botão "Plano de quitação" em Dívidas) com avalanche, bola de neve e só o mínimo, a data de quitação, os juros, o gráfico e a ordem. Os juros e a parcela das dívidas em aberto ficam no navegador.
- **Testes:** 7 novos no shared (`payoff.test.ts`) e 5 na web; o de 360 px cobre `/dividas/plano`.

## Sub-projeto 6: dívidas com credores — no ar desde 2026-11-19 (PRs #24 e #25)

- **Spec:** `docs/superpowers/specs/2026-11-18-fincontrol-sp6-dividas-design.md` (V1–V13), com as decisões tomadas pelo agente. Fecha a seção 03 da ideia original (credores, valor original × atualizado, juros e multas, acordo, pagamentos, histórico de negociações, progresso).
- **Migrations:** `20261118221341_dividas` (tabelas `debts` e `debt_events`, coluna `transactions.debt_id`) e `20261118235500_dividas_checagens` (checagens da revisão final). **Antes do deploy da API, aplicar no Supabase.**
- **Regra central (V3):** o saldo nunca é guardado. Ele sai das âncoras (atualizações de valor e acordos) menos os pagamentos feitos depois delas (`packages/shared/src/debt.ts`). Por isso, apagar ou editar um pagamento em Lançamentos não desarruma nada.
- **Entregue:**
  - `/dividas` e `/dividas/:id`, no menu do computador, no Perfil e no link "Ver dívidas" do painel;
  - atualizar valor, registrar negociação, fechar e cancelar acordo (as parcelas viram lançamentos pendentes na categoria "Dívidas e acordos"), pagamento avulso, linha do tempo;
  - `others` no total de dívidas (painel, relatório, PDF, Excel) e as dívidas na ferramenta `saldos_e_dividas` do assistente;
  - as parcelas de acordo seguem as travas das de empréstimo (não podem ser apagadas nem mudar de valor em Lançamentos, e a conta não pode ser arquivada);
  - na demo, "Conta de luz atrasada" em aberto e "Crediário da loja de móveis" em acordo.
- **Revisão final:** seção 7 da spec (pagamento contado duas vezes, entrada do acordo, corridas).
- **Testes:** 144 no shared, 314 na API e 201 na web, além de 14 E2E (novo: `e2e/tests/dividas.spec.ts`; o de 360 px cobre `/dividas` e o detalhe, e pegou uma grade sem `grid-cols-1` que cortava os cartões).

## Assistente com IA (2026-11-18, branch feat/assistente)

- **Spec:** `docs/superpowers/specs/2026-11-18-fincontrol-assistente-ia-design.md` (A1–A12).
- **Migration:** `20261118120000_assistente` (coluna `profiles.ai_consent_at` e tabela `ai_usage`). **Antes do deploy da API, aplicar no Supabase.**
- **Variáveis na Vercel (`fincontrol-api`):**
  - `ANTHROPIC_API_KEY` (o console gera chaves `sk-ant-usr-`; as antigas são `sk-ant-api03-`): sem ela, o assistente fica desligado. **Quem cadastra é o usuário**, pelo comando `! cd apps/api && npx vercel env add ANTHROPIC_API_KEY production`, porque o agente não pode digitar chaves;
  - `AI_ALLOWED_EMAILS`: os e-mails que podem usar (`*` libera todas as contas reais; vazia, ninguém usa);
  - `AI_MODEL` (opcional): o padrão é `claude-haiku-4-5-20251001`.
- **Entregue:**
  - `/assistente` no menu do computador, no Perfil e no atalho do painel;
  - consentimento na primeira vez e seção nova na política de privacidade;
  - 5 ferramentas só de leitura (resumo do período, busca de lançamentos, orçamento, metas, saldos e dívidas);
  - conversa só na aba (`sessionStorage`), com as últimas 7 mensagens enviadas a cada pergunta;
  - limites de 100 perguntas por pessoa e 400 no total por dia, guardados em `ai_usage` com os tokens gastos, e 30 por hora contra rajadas;
  - a demo não usa o assistente.
- **Testes:** 133 em shared, 283 na API e 182 na web, além de 13 E2E (o de 360 px cobre `/assistente`).
- **No ar em 2026-11-18** (PRs #21, #22 e #23). A migration foi aplicada em produção. `AI_ALLOWED_EMAILS` libera o usuário e a Juliana.
- **Teste em produção:** feito na conta do usuário (vazia), com perguntas reais, contexto entre perguntas, "Nova conversa", retirar e aceitar o consentimento, e a tela a 360 px (num iframe).
- **Markdown:** o Haiku usa markdown mesmo com o pedido para não usar. O servidor limpa a resposta (`plainText` em `assistant.service.ts`).


## Exportação em Excel para análise (2026-11-18, branch feat/excel)

- **Spec:** `docs/superpowers/specs/2026-11-18-fincontrol-excel-analise-design.md` (E1–E10), com o escopo combinado com o usuário. Sem migration.
- **Entregue:** `GET /reports/export.xlsx` (`exceljs`) e o botão "Baixar Excel" nos relatórios. As abas são Resumo, Lançamentos (Tabela do Excel com filtros), Por categoria (variação em fórmula e "antes × agora" contra a média dos 3 meses anteriores), Mensal, Ano contra ano (até 12 meses), Onde o dinheiro vai (descrições agrupadas), Dia da semana (média diária no fim de semana e nos dias úteis), Pequenos gastos (abaixo de R$ 50), Fixos e variáveis, Dívidas e Saldos. O arquivo recalcula ao abrir (`fullCalcOnLoad`).
- **Dependência:** o `uuid` do `exceljs` foi forçado para a versão 11 (`overrides` na raiz), sem o alerta da 8.
- **E2E:** confere só a assinatura do `.xlsx` (o carregador do Playwright não lê o `exceljs`); o conteúdo é testado na API. `XLSX_OUT=<arquivo>` salva a planilha baixada da demo.
- **Pendente do Web Push:** as chaves VAPID ainda não estão na Vercel (comando no fim da conversa de 2026-11-18).


## Sub-projeto 5, Parte B: Web Push (2026-11-17, branch feat/web-push)

- **Spec:** seção "Parte B" de `docs/superpowers/specs/2026-11-17-fincontrol-sp5-notificacoes-design.md` (decisões W1–W7).
- **Migration:** `web_push` (tabela `push_subscriptions` e `notifications.pushed_at`). **Antes do deploy da API, aplicar no Supabase** pelo comando do usuário.
- **Chaves VAPID:** as de produção estão em `.secrets/vapid.env` (o contato VAPID é o endereço do site, não um e-mail). Vão para as variáveis `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` do projeto `fincontrol-api` na Vercel. Sem elas, o push fica desligado e o Perfil mostra "ainda não estão disponíveis". As chaves de teste ficam em `apps/api/.env.test`.
- **Entregue:**
  - ativação no Perfil (bloco Notificações), com aviso de teste e desligar neste aparelho; explica os casos de bloqueio, de navegador sem suporte e do iPhone sem o app instalado;
  - envio diário às 08:00 de Brasília (cron `send-push`, `0 11 * * *`): uma mensagem por pessoa com os avisos novos não lidos, cada aviso uma vez só, sem contas demo; assinatura expirada é apagada;
  - só endereços de serviços de push conhecidos (Google, Mozilla, Apple, Microsoft), contra SSRF;
  - `public/push-sw.js`, carregado pelo service worker do PWA, mostra o aviso e abre o app só no próprio site.
- **Desligar:** `POST /push/unsubscribe` com o endereço no corpo, porque o log grava as URLs.
- **Testes:** 129 em shared, 260 na API e 172 na web, além de 13 E2E. O E2E pegou o `import default` do `web-push` 4, que é ESM só com exports nomeados e que o Vitest aceitava.
- **Revisão final (revisor novo):** a lista contra SSRF resistiu a todas as tentativas de contorno. Corrigidos: sair da conta cancela a assinatura do navegador (os avisos de uma pessoa não chegam para a próxima); abrir o Perfil confirma a assinatura no servidor antes de mostrar "ligado"; no máximo 10 aparelhos por pessoa e assinatura que só falha há 30 dias é apagada; falha de envio vai para o log (status e host); chaves VAPID com formato validado; avisos reservados de forma atômica (dois envios juntos não repetem, e sem nenhum aparelho recebendo eles voltam para o próximo); clique na notificação abre janela nova se a atual não for do service worker; iPad reconhecido.
- **Teste manual em produção:** ativar no navegador e receber o aviso de teste.


## Sub-projeto 5, Parte A: central de notificações (2026-11-17, branch feat/notificacoes)

- **Spec:** `docs/superpowers/specs/2026-11-17-fincontrol-sp5-notificacoes-design.md`, com as decisões N1–N11 tomadas pelo agente. **Plano:** `docs/superpowers/plans/2026-11-17-fincontrol-sp5-notificacoes.md`.
- **Migration:** `20261117223553_notificacoes` (tabela `notifications` e a coluna `profiles.notification_prefs`), **aplicada no Supabase em 2026-11-17** pelo comando do usuário, antes do merge.
- **Entregue:**
  - o sino com os não lidos no topo de todas as telas e a página `/notificacoes`, com os avisos do mais urgente ao menos (contas vencidas e a vencer, faturas, orçamento e metas concluídas);
  - os avisos são calculados na hora, e o banco guarda só a memória (chave, quando apareceu e quando foi lido). Um aviso some sozinho quando o assunto se resolve, e a mudança de faixa ou de vencimento muda a chave, então ele volta como não lido;
  - as preferências no Perfil (tipos e antecedência de 1, 3 ou 7 dias), que mudam na hora e voltam ao estado anterior se o salvamento falhar;
  - o cron diário (`cleanup-demo`) também apaga a memória de avisos inativos há mais de 60 dias;
  - na demo, uma conta vencendo em 2 dias e a meta concluída "Notebook novo".
- **Cabeçalho do celular:** com o sino, o selo da demo desce para uma segunda linha. O teste de 360 px agora mede o cabeçalho (transbordo e sobreposição com o sino), e foi conferido que ele falha sem a correção.
- **Testes:** 128 em shared, 247 na API e 160 na web, além de 13 E2E (novo: `e2e/tests/notificacoes.spec.ts`).
- **Revisão final (revisor novo):** nada crítico. Corrigidos: o sino não atualizava ao trocar de tela (agora atualiza com o dado velho e ao voltar para a aba); "Pagar" leva ao mês do vencimento (`/lancamentos?mes=AAAA-MM`); preferências salvas pela mutação com estado otimista e ressincronização; "marcar todas" calcula uma vez só. Aceitos e registrados na spec (seção 7.1): memória de tipo desligado por mais de 60 dias e muitas contas vencidas.
- **Pendência do sub-projeto 4 (aceita, não corrigida):** se a 1ª parcela de uma compra feita nos dias 29 a 31 for excluída, a data da compra reconstruída para a dívida do cartão pode ficar 1 ou 2 dias antes. O mês fica certo, então relatório e painel não mudam.
- **Parte B (próxima):** avisos no celular e no navegador (Web Push). Precisa de chaves VAPID nas variáveis da Vercel e de um envio diário.


## Sub-projeto 4: relatórios e exportação (2026-11-17, branch feat/relatorios)

- **Spec:** `docs/superpowers/specs/2026-11-17-fincontrol-sp4-relatorios-exportacao-design.md`, com as decisões R1–R13 tomadas pelo agente. **Plano:** `docs/superpowers/plans/2026-11-17-fincontrol-sp4-relatorios-exportacao.md`.
- **Sem migration:** tudo sai das tabelas que já existem.
- **Entregue:**
  - `/relatorios` com os períodos "Mês", "Ano" e "12 meses": resumo com comparação, categorias, evolução mensal, evolução das dívidas, maiores despesas, saldos no fim do período e notas;
  - `GET /reports`, `GET /reports/export.csv` (padrão do Excel brasileiro) e `GET /reports/export.pdf` (`pdf-lib`, A4);
  - "Total de dívidas" no painel (`debts` no `/dashboard/summary`), com o link "Ver relatórios";
  - "Relatórios" no menu do computador e no Perfil. A barra do celular continua com 6 itens;
  - as pendências do sub-projeto 3: juntar categorias leva o limite (e o diálogo avisa), e o PUT de orçamento devolve o id gravado.
- **Regras de dívida:** a do cartão conta a compra parcelada inteira desde a 1ª parcela, menos pagamentos e estornos (cartão arquivado entra). A do empréstimo é o saldo devedor Price com as parcelas pagas até a data, o mesmo número da tela do empréstimo.
- **Downloads:** a web nomeia o arquivo sozinha (o CORS esconde o `Content-Disposition`) e manda o token só no cabeçalho.
- **Testes:** 120 em shared, 236 na API e 149 na web, além de 12 E2E (novo: `e2e/tests/relatorios.spec.ts`). O teste de 360 px cobre `/relatorios`.
- **Revisão final (revisor novo):** nenhum achado crítico ou alto. Os 5 baixos foram corrigidos: ano antes de 2000 dá 400 (antes, 500); parcela "já paga" adiantada conta no dia do cadastro; acentos decompostos no PDF; título de seção nunca sozinho no pé da página; eixo dos gráficos com "1,5 mil" ou reais abaixo de R$ 1 mil.
- **Cuidado ao editar no Windows:** um `﻿` literal num arquivo-fonte quebra o lint (`no-irregular-whitespace`). Use o escape.


## Sub-projeto 3: planejamento e metas (2026-11-16, branch feat/planejamento)

- **Spec:** `docs/superpowers/specs/2026-11-16-fincontrol-sp3-planejamento-metas-design.md`. As decisões P1–P10 foram tomadas pelo agente, a pedido do usuário ("não me pergunte mais"). **Plano:** `docs/superpowers/plans/2026-11-16-fincontrol-sp3-planejamento-metas.md`.
- **Entregue:**
  - limite mensal por categoria, com o comprometido (pago + a pagar) e as faixas "Dentro", "Perto do limite" e "Estourou";
  - sobra planejada e previsão de 3 meses;
  - metas com depósitos e retiradas, situação e aporte mensal, além do atalho de reserva;
  - o bloco "Orçamento do mês" no painel;
  - na demo, 4 limites (um perto, um estourado) e 2 metas.
- **Navegação:** "Planejamento" entrou no lugar de "Categorias" na barra do celular. Categorias continua no menu do computador e no Perfil.
- **Testes:** o teste de 360 px agora mede conteúdo cortado (o `overflow-x: clip` escondia). Ele achou e corrigiu um corte antigo na legenda do gráfico de categorias.
- **Testes:** 92 em shared, 218 na API e 134 na web, além de 11 E2E.
- **Antes do deploy da API:** aplicar a migration `20261116133954_planejamento` no Supabase (`npx prisma migrate deploy` pelo pooler na porta 5432).

## Sub-projeto 2, Parte A: cartões de crédito (2026-11-13, branch feat/cartoes)

- **Spec:** `docs/superpowers/specs/2026-11-12-fincontrol-sp2-credito-design.md`. **Plano executado:** `docs/superpowers/plans/2026-11-12-fincontrol-sp2-parte-a-cartoes.md` (13 tarefas, um commit por tarefa).
- **Entregue:**
  - cartão como conta `credit_card`, com limite, dia de fechamento e de vencimento, e a conta pagadora;
  - compras à vista e parceladas (até 48x), com o mês da fatura gravado na transação;
  - faturas (aberta, fechada, paga, vencida) e pagamento como transferência;
  - "A pagar" no painel com as faturas, inclusive de cartão arquivado;
  - o tile "Comprometimento de renda" (C13: ≤ 30% "Na meta", até 40% "Atenção", acima disso "Alto"), com o status seguindo o número arredondado exibido;
  - a demo com "Cartão principal", faturas pagas, uma fechada, a aberta e um notebook em 10x;
  - a página `/cartoes/:id` e o link "Ver faturas" em Contas.
- **Testes:** 60 em shared, 172 na API e 95 na web, além de 9 E2E (novo: `e2e/tests/cartao.spec.ts`). O teste de 360 px passou a cobrir a página de faturas. Lint e typecheck limpos.
- **No ar desde 2026-11-15:** PR #11 mergeado (`ebc6d58`). A migration `20261112151556_cartoes` foi aplicada no Supabase antes do merge. A produção foi conferida com Playwright pela demo, a 1440 px e a 360 px: painel, Contas e faturas sem erros e sem rolagem horizontal.
- **Revisão do CodeRabbit:** 5 correções, cada uma com teste. A regra da média do comprometimento (meses sem receita ficam fora) foi mantida e registrada na spec C13.

## Sub-projeto 2, Parte B: empréstimos (2026-11-15, branch feat/emprestimos)

- **Plano executado:** `docs/superpowers/plans/2026-11-15-fincontrol-sp2-parte-b-emprestimos.md` (11 tarefas). Os desvios D1–D6 da spec foram aceitos pelo usuário em 2026-11-15.
- **Entregue:**
  - empréstimos com taxa real (Price), custo total, juros, saldo devedor e quitação estimada;
  - parcelas restantes como lançamentos pendentes (`loanId`), na categoria nova "Empréstimos e financiamentos";
  - comparação com o banco e com a mediana do mercado (Banco Central), com fonte e período;
  - as parcelas do mês no comprometimento de renda;
  - na demo, um financiamento de veículo com 12 de 48 parcelas pagas;
  - as páginas `/emprestimos` e `/emprestimos/:id` e o item "Empréstimos" no menu. A barra do celular, agora com 6 itens, usa fonte de 10 px.
- **Testes:** 77 em shared, 198 na API e 115 na web, além de 10 E2E (novo: `e2e/tests/emprestimo.spec.ts`).
- **No ar desde 2026-11-15:** PR #12 mergeado (`4e52faa`). A migration `20261115195644_emprestimos` foi aplicada no Supabase antes do merge, e a primeira sincronização com o Banco Central gravou as 6 modalidades. A produção foi conferida pela demo, a 1440 px e a 360 px: painel (comprometimento de 16%), lista, detalhe e comparação ("7º de 39"), sem erros e sem rolagem horizontal.
- **Sincronização das taxas:** é automática, toda segunda às 07:00 UTC. Para rodar na mão: `GET /api/v1/internal/cron/sync-bank-rates` com `Authorization: Bearer <CRON_SECRET>`. Leva cerca de 1 minuto.
- **Regras vindas das revisões:**
  - parcela de empréstimo não pode ser excluída nem ter o valor mudado em Lançamentos (422);
  - a conta que paga parcelas pendentes não pode ser arquivada (422) nem excluída (409);
  - "banco do brasil" na busca acha "BCO DO BRASIL S.A.";
  - quando as parcelas somam menos que o valor recebido, a tela mostra "sem juros".
- **Leitura da API do Banco Central (2026-11-15):** só o imobiliário é mensal. Crédito pessoal, consignado e veículos vêm por semana, em `TaxasJurosDiariaPorInicioPeriodo`. As respostas gravadas para os testes ficam em `apps/api/test/fixtures/`.

## Onde estamos (sub-projeto 1)

- **Sub-projeto 1, Parte 1 (API): concluída** e na `main`.
  - 131 testes verdes: 39 em shared e 92 na API, contra Postgres real.
  - Lint e typecheck limpos.
  - Smoke test do servidor real OK.
- Spec: `docs/superpowers/specs/2026-11-11-fincontrol-fundacao-fluxo-caixa-design.md`
- Plano executado: `docs/superpowers/plans/2026-11-11-fincontrol-sp1-parte1-api.md`

## Supabase (criado em 2026-11-11)

- **Projeto:** `fincontrol` (ref `ojywswdjhjmwnfhalntl`, região sa-east-1, plano gratuito), criado pela CLI (`npx supabase`, já autenticada na conta do usuário).
- **Segredos:** em `.secrets/`, que é gitignored: senha do banco, chaves da API, `api.production.env` e `web.production.env`. O `apps/web/.env.local` já aponta para o Supabase.
- **Banco:** migrations aplicadas pelo pooler `aws-0-sa-east-1.pooler.supabase.com` (5432 para migrations, 6543 em runtime com `sslmode=require&uselibpqcompat=true`).
  - Em produção, a conexão valida a cadeia e o host contra a CA oficial do Supabase (`DATABASE_CA_CERT` na Vercel; cópia em `.secrets/supabase-prod-ca-2021.crt`). A CA vale até 2031-04-26. Com a CA, `pgConfig` tira os parâmetros SSL da URL, porque no `pg` eles sobrescreveriam a validação.
- **Auth:** login anônimo ligado e confirmação de e-mail ligada, via `supabase config push`. O `site_url` é http://localhost:5173 e deve ser trocado pela URL da Vercel no deploy. O Google OAuth está ligado desde 2026-11-11 e foi verificado: o redirect do Supabase leva ao client certo.
- **Config versionada:** `supabase/config.toml` (projeto já vinculado com `supabase link`) espelha o remoto. `echo n | npx supabase config push` mostra o diff sem aplicar nada e hoje dá "up to date" em todos os serviços. Os redirects permitidos são `localhost:5173` e `localhost:4173`. O Google está `enabled = true`. O client id e o secret ficam em `.secrets/google-oauth.env` e precisam ser exportados antes de qualquer `config push`, senão o push manda valores vazios.
- **Google Cloud:** projeto `fincontrol-514416`, OAuth client "FinControl Web (Supabase)" com o callback `https://ojywswdjhjmwnfhalntl.supabase.co/auth/v1/callback`.
  - O app está em modo **Testando**: só os usuários de teste conseguem logar (hoje, o e-mail do dono). Para abrir ao público, publique o app na tela Público-alvo.
- **Verificado de ponta a ponta:** login anônimo → `POST /demo/seed` → dashboard com dados (API local contra o Supabase real).

## Vercel (2026-11-11, branch feat/sp1-deploy)

- **Projetos:** dois, conectados ao repo do GitHub (`vercel link --repo` gera `.vercel/repo.json`, gitignored).
  - `fincontrol-web`: root `apps/web`, domínio https://fincontrol-gb.vercel.app.
  - `fincontrol-api`: root `apps/api`, domínio https://fincontrol-api-gb.vercel.app.
- **API:** a entrada é `src/index.ts` com `export default app`. O `src/server.ts` só serve para o dev local.
  - Precisa de `VERCEL_EXPERIMENTAL_BACKENDS=1`: os imports sem extensão e o `@fincontrol/shared` em TS não rodam no builder padrão.
  - O cron diário fica em `apps/api/vercel.json`.
- **Web:** o rewrite de SPA fica em `apps/web/vercel.json`.
- **Variáveis:** de produção e de preview, todas carregadas a partir de `.secrets/`. O `.vercelignore` da raiz impede o upload de `.secrets` e `.env*`.
- **Logs:** o logger HTTP registra só id, método, URL e status. Antes, gravava todos os headers, inclusive tokens da Vercel e IP/geolocalização.
- **Estado:**
  - Web em produção. Foi o primeiro deploy do projeto, e a Vercel promoveu sozinha.
  - API validada em preview: health, 401 sem token, `/me` e `/accounts` com sessão anônima real.
  - API em produção desde 2026-11-11, com deploy feito pelo usuário. Verificado no navegador: login anônimo, demo e dashboard com dados reais.
- **Supabase:** `site_url` = https://fincontrol-gb.vercel.app, que também está na lista de redirects.
- **Pendências:**
  - **CORS de previews: resolvido.** `WEB_PREVIEW_ORIGIN_PATTERN` é uma regex que o app ancora sozinho, configurada na Vercel com as URLs do time.
  - **Supabase, redirects dos previews: resolvido** (pelo dashboard, autorizado pelo usuário). O padrão é `https://fincontrol-*-gabriel-botelhos-projects.vercel.app/**`, que cobre só os previews do FinControl. O `config.toml` está espelhado e o diff deu zero.
  - **PR #3 mergeado na `main`.** O deploy de produção dos dois projetos foi verificado: health ok e CORS de preview ativo.
  - **Google:** o app está publicado ("Em produção") desde 2026-11-11, com a política em `/privacidade`. Qualquer conta Google consegue entrar.
  - Na Vercel, o Git Bash reescreve caminhos `/api/...` no `vercel curl`. Use `MSYS_NO_PATHCONV=1`.

## Próximo passo

- **Parte 2 (Web): concluída** (branch feat/sp1-web, mergeada). Inclui 42 testes, build com PWA e verificação visual sem rolagem horizontal em 360 px. A direção visual está em DESIGN.md ("Aurora no cofre", dourado, com o CoraHub como referência), e a arte de entrada foi gerada no Higgsfield.
- **Parte 3 (combinar com o usuário):**
  - Deploy na Vercel (web + API), com Supabase (Auth: e-mail, Google, anônimo) e Google OAuth.
  - E2E com Playwright: feito (`e2e/`, 7 cenários no CI, com o provedor de identidade simulado em `e2e/fake-auth.ts`).
  - README de vitrine: feito (as imagens vêm de `SCREENSHOTS=1 npm run test:e2e -- screenshots`).
- **Revisão final da Parte 2:** feita como autorrevisão. Corrigido o logout com token expirado, que deixava a sessão presa (teste RED→GREEN). As pendências menores estão na seção abaixo.

## Pendências registradas na revisão final (menores)

Resolvidas em 2026-11-11, cada uma com teste RED→GREEN:

- **Seed da demo atômico.** Roda numa transação do Postgres (`inTransaction` no container). Quem recarrega no meio não vê dados pela metade, e uma falha não trava mais a demo.
- **Busca:** `%`, `_` e `\` são tratados como texto (`escapeLike` no repositório de lançamentos).
- **"Esta e as próximas":** mover uma ocorrência paga para a data de outra paga da mesma série dá 422 com mensagem clara, antes de qualquer escrita. Antes dava 500.
- **Build sem variáveis:** mostra a tela "O FinControl não está configurado", com os nomes das variáveis, em vez da tela em branco (`checkEnv` + `ConfigErrorScreen`).
- **Corrigido antes:** criar um item enquanto a lista ainda carregava pela primeira vez não o mostrava (corrida do React Query). Agora `useFinanceMutation` cancela antes de invalidar.

- **Nova tentativa da demo:** depois de uma falha no seed, a nova tentativa reaproveita o usuário anônimo existente.
- **Cron:** registrado na Vercel (`0 6 * * *`). Testado em produção: 401 sem segredo e `{"deleted":0}` com segredo.
- **Google:** login testado de ponta a ponta pelo usuário em 2026-11-12.

## Termos e região (2026-11-12)

- Os termos de uso estão em `/termos`, com idade mínima de 18 anos. A tela de entrada avisa e liga para os termos.
- A API está fixada em São Paulo (`apps/api/vercel.json` → `regions: ["gru1"]`). Antes rodava em `iad1` (EUA), e cada consulta ao banco cruzava o continente.

## Skills de finanças (2026-11-12)

- Há 25 skills em `.claude/skills/`, escolhidas entre 696 e auditadas. O mapa de onde cada uma entra no produto está em `docs/skills-no-fincontrol.md`.
- CodeRabbit (app do GitHub) está instalado só no repositório FinControl e revisa as PRs.

## Como rodar

Ver o `README.md` (`npm run db:up`, `npm run db:migrate`, `npm run dev:api`, `npm test`).
