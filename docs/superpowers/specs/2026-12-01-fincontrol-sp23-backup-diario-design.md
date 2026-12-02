# Sub-projeto 23 — Backup diário do banco (design)

_2026-12-01. Primeiro dos quatro sub-projetos da assinatura (A backup → B planos e acesso → C pagamento com Mercado Pago → D escala e lançamento), aprovados pelo usuário._

## Por que

O banco de produção (Supabase, projeto `fincontrol`, ref `ojywswdjhjmwnfhalntl`, sa-east-1) está no plano gratuito, que **não tem backup automático** (página de preços do Supabase, conferida em 2026-12-01). O usuário decidiu ficar no gratuito até os primeiros assinantes (o sub-projeto D leva ao Supabase Pro). Até lá, um erro, uma migration ruim ou um incidente do provedor apagaria os dados sem volta. Pergunta do usuário que este sub-projeto responde: "os dados que os usuários salvarem hoje vão estar lá daqui 1 ou 2 meses?".

## Decisões (aprovadas pelo usuário)

| # | Decisão | Motivo |
|---|---|---|
| B1 | Backup **diário**, guardado por **30 dias** (as cópias mais antigas são apagadas sozinhas). | Mesmo custo (zero) que o semanal; perde no máximo um dia. |
| B2 | Tudo roda num **repositório privado novo**, `GabrielBotelhoeng/fincontrol-backups`, com GitHub Actions agendado. O repositório do código é público e não recebe nada disto (nem segredos, nem logs do backup). | Gratuito; separado do provedor do banco (se o Supabase falhar, o backup não cai junto). O usuário autorizou criar o repositório. |
| B3 | Cada cópia é **criptografada antes de sair do runner** com `age` (chave pública no workflow). A chave privada fica (a) no gerenciador de senhas do usuário e (b) como segredo do Actions do repositório privado, só para o teste de restauração (B5). | Um vazamento do repositório ou das cópias não expõe dados financeiros (LGPD). Segredos do Actions não são legíveis nem pelo dono depois de gravados. |
| B4 | A cópia inclui **o que é preciso para restaurar**: papéis (roles), estrutura e dados do schema `public` **e do `auth`** (usuários e identidades do login). | Sem o `auth`, um banco restaurado teria os dados sem os donos. |
| B5 | **Teste de restauração semanal**: pega a cópia mais recente, descriptografa, restaura num Postgres temporário do próprio runner (mesma versão principal do Supabase) e confere que as tabelas existem e que as contagens de linhas batem com as gravadas no momento do backup. | Backup que nunca foi restaurado não é backup. |
| B6 | Falha em qualquer um dos dois jobs **avisa o usuário por e-mail** (aviso padrão do GitHub para workflow agendado que falha). | Sem painel novo, sem custo. |
| B7 | Um **passo a passo de restauração** em `docs/operacao/restaurar-backup.md` (no repositório público, sem segredos): como baixar, descriptografar e restaurar num projeto Supabase novo ou no mesmo. | Num dia ruim, ninguém improvisa. |

## Como (técnico)

- **Conexão:** pelo pooler de sessão do Supabase (`aws-0-sa-east-1.pooler.supabase.com:5432`, usuário `postgres.ojywswdjhjmwnfhalntl`), porque o endereço direto do plano gratuito é só IPv6 e os runners do GitHub não têm IPv6. A URL vai no segredo `SUPABASE_DB_URL` do repositório privado (o usuário grava; ninguém cola no chat).
- **Dump:** `supabase db dump` (CLI oficial) em três arquivos — `roles.sql` (`--role-only`), `schema.sql` e `data.sql` (`--data-only --use-copy`) —, que é o formato que o Supabase documenta para migrar e restaurar projetos e já trata os schemas internos. Na implementação, confirmar que o `data.sql` traz `auth.users` e `auth.identities`; se não trouxer, acrescentar um `pg_dump --data-only --schema=auth` com o cliente da mesma versão principal do servidor.
- **Contagens:** no mesmo job, uma consulta grava `contagens.json` (tabela → número de linhas) de `public`, `auth.users` e `auth.identities`, que vai junto na cópia e é a referência do teste B5.
- **Pacote:** os quatro arquivos num `.tar.gz` → `age -r <chave pública>` → `fincontrol-AAAA-MM-DD.tar.gz.age`.
- **Onde guardar:** como **asset de uma Release** do repositório privado (uma Release por dia, tag `backup-AAAA-MM-DD`). Assets de Release não contam na cota de 500 MB de armazenamento do Actions nem incham o histórico do git (arquivos binários commitados ficariam para sempre). O job apaga Releases e tags com mais de 30 dias.
- **Horário:** 06:00 UTC (03:00 de Brasília), fora do horário de uso.
- **Teste B5:** domingo, 08:00 UTC. Sobe `postgres:<versão principal do Supabase>` como serviço do job, aplica `roles.sql`, `schema.sql` e `data.sql` (criando antes os schemas, papéis e extensões que o Supabase espera, conforme a documentação de restauração), refaz as contagens e compara com o `contagens.json`. Qualquer diferença falha o job.
- **Custos:** zero (repositório privado e minutos do Actions do plano gratuito; o job diário leva poucos minutos, longe dos 2.000 min/mês).

## Fora do escopo

- Backup do código (já está no GitHub) e de arquivos do Storage do Supabase (o FinControl não guarda arquivos lá).
- PITR e backups do Supabase Pro (sub-projeto D).
- Restaurar sozinho em produção: a restauração é sempre manual, pelo passo a passo (B7), com aprovação do usuário.

## Critérios de aceite

1. O workflow diário roda pelo agendamento e manualmente (`workflow_dispatch`) e publica `fincontrol-AAAA-MM-DD.tar.gz.age` numa Release do repositório privado.
2. O arquivo publicado não abre sem a chave (conferido: `tar` sobre o `.age` falha; `age -d` com a chave abre).
3. A cópia traz `public`, `auth.users` e `auth.identities` (conferido no teste B5 pelas contagens).
4. O teste semanal restaura a cópia mais recente num Postgres temporário e as contagens batem; uma contagem adulterada de propósito faz o job falhar (teste negativo, rodado uma vez na implementação).
5. Releases com mais de 30 dias são apagadas (conferido com uma Release antiga de teste).
6. Nenhum segredo, URL de banco ou dado aparece nos logs do Actions nem no repositório público.
7. `docs/operacao/restaurar-backup.md` existe e foi seguido uma vez de ponta a ponta na implementação.

## O que o usuário faz

1. Guardar a chave privada do `age` no gerenciador de senhas (gerada na implementação e entregue sem passar pelo chat).
2. Gravar o segredo `SUPABASE_DB_URL` no repositório privado (`gh secret set` no terminal dele, ou pela página do GitHub).
