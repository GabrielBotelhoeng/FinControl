# Restaurar o banco a partir do backup diário

_Sub-projeto 23 (B7). Não há nenhum segredo neste arquivo: URLs e chaves aparecem como `<...>`._

O banco de produção (Supabase, projeto `fincontrol`, Postgres 17) é copiado todo dia às 06:00 UTC (03:00 de Brasília) pelo repositório privado `GabrielBotelhoeng/fincontrol-backups`. Cada cópia é criptografada com `age` e fica 30 dias como asset de uma Release `backup-AAAA-MM-DD`. Aos domingos, um teste automático restaura a cópia diária mais recente num Postgres temporário e confere as contagens, e o `ensaio-restauracao` segue este passo a passo (trio da CLI) num Supabase local do GitHub.

## 1. Quando usar

- Perda ou corrupção de dados em produção (migration ruim, exclusão por engano, incidente do provedor).
- **Sempre com aprovação do usuário.** A restauração nunca é automática.
- Antes de restaurar por cima da produção, guarde o estado atual numa **cópia avulsa**, que não substitui a do dia (a cópia diária boa continua intacta): `gh workflow run backup-diario --repo GabrielBotelhoeng/fincontrol-backups -f sufixo=pre-restauracao` e espere ficar verde. Ela vira a Release `backup-AAAA-MM-DD-pre-restauracao`, fica fora da limpeza dos 30 dias e do teste semanal; apague-a à mão quando não precisar mais (`gh release delete backup-AAAA-MM-DD-pre-restauracao --cleanup-tag --repo GabrielBotelhoeng/fincontrol-backups`).

## Ferramentas

**No seu computador** (fora de qualquer container): `gh` logado numa conta com acesso ao repositório privado e `git`. É com eles que você baixa a cópia (passo 2) e clona os scripts (passo 4); o container do Postgres não tem `gh` nem acesso à sua conta.

**Para abrir, restaurar e conferir** (passos 3 a 5): `age`, `tar`, `psql` 17 e `jq`. No Windows, sem essas ferramentas, use um container **montando a pasta onde você já baixou a cópia e clonou os scripts**: `docker run --rm -it -v "$PWD":/w -w /w postgres:17 bash` e, dentro dele, `apt-get update && apt-get install -y age jq`.

## 2. Baixar

```bash
gh release list --repo GabrielBotelhoeng/fincontrol-backups
gh release download backup-AAAA-MM-DD --pattern '*.age' --repo GabrielBotelhoeng/fincontrol-backups
```

Rode no seu computador, numa pasta temporária **fora** de qualquer repositório e fora do OneDrive.

## 3. Abrir

Copie a chave privada do gerenciador de senhas (anotação "FinControl backup - chave age") para um arquivo temporário, por exemplo `chave-age.txt`, e:

```bash
age -d -i chave-age.txt fincontrol-AAAA-MM-DD.tar.gz.age | tar -xzf -
```

Saem cinco arquivos: `roles.sql`, `schema.sql`, `data.sql` (formato oficial da CLI do Supabase), `verificacao.dump` (usado pelo teste semanal) e `contagens.json` (linhas de cada tabela no momento do backup).

## 4. Restaurar num projeto Supabase (novo ou o mesmo)

Antes, no seu computador, clone os scripts do repositório privado na mesma pasta da cópia (`gh repo clone GabrielBotelhoeng/fincontrol-backups`); depois, já no container se for o caso, ajuste o `data.sql`:

```bash
fincontrol-backups/scripts/ajustar-data-sql.sh data.sql
```

Ele tira os blocos das tabelas de vetores do Storage (`storage.buckets_vectors` e `storage.vector_indexes`), que a documentação do Supabase aponta como causa comum de erro ao restaurar (no ensaio de 2026-12-02 deu `permission denied for table buckets_vectors`). O FinControl não usa o Storage; o script diz quantas linhas tirou (deve ser 0).

Depois, o método oficial do Supabase ("Backup and restore using the CLI", conferido em 2026-12-01; confira de novo no dia, porque pode mudar). Use a URL do **pooler de sessão** (painel do Supabase › Connect › Session pooler, porta 5432) do projeto de destino:

```bash
psql \
  --single-transaction \
  --variable ON_ERROR_STOP=1 \
  --file roles.sql \
  --file schema.sql \
  --command 'SET session_replication_role = replica' \
  --file data.sql \
  --dbname "<URL do pooler de sessão do destino>"
```

- `SET session_replication_role = replica` desliga os gatilhos durante a carga dos dados (evita, por exemplo, criptografar uma coluna duas vezes).
- Num projeto que já tem dados (restaurar por cima), o `schema.sql` falha em objetos que já existem. O caminho mais seguro é restaurar num **projeto novo**, conferir (passo 5) e só então apontar a API para ele (passo 6).
- Se o destino for Postgres 15, comente antes a linha só do 17: `sed -i 's/^SET transaction_timeout/-- &/' data.sql`.

## 5. Conferir

Compare o banco restaurado com as linhas do próprio `data.sql`:

```bash
psql "<URL do pooler de sessão do destino>" -X -q -t -A -f fincontrol-backups/scripts/counts.sql > restauradas.json
fincontrol-backups/scripts/counts-from-data-sql.sh data.sql > no-data-sql.json
fincontrol-backups/scripts/compare-counts.sh no-data-sql.json restauradas.json
```

Sem saída e com código 0: as contagens batem. Se não baterem, o script mostra a diferença tabela por tabela.

O `contagens.json` da cópia também serve de referência, mas pode diferir do `data.sql` em poucas linhas de `auth.users`: o `data.sql` e as contagens são lidos em momentos diferentes do backup, e um visitante da demo pode entrar no meio. (O teste semanal usa o `verificacao.dump`, que sai do mesmo instante das contagens.)

Este passo a passo foi seguido de ponta a ponta no workflow `ensaio-restauracao` do repositório privado (Supabase local no runner, 2026-12-02): 22 tabelas restauradas com as linhas do `data.sql`.

## 6. Depois

- Se o projeto mudou, atualize `DATABASE_URL` (pooler de transação, porta 6543) e `DIRECT_URL` (pooler de sessão, porta 5432) da API na Vercel e faça um novo deploy.
- Se o projeto mudou, o login também precisa apontar para ele. Na Vercel, atualize na **API** `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` (e `DATABASE_CA_CERT`, se o certificado do projeto novo for outro) e na **web** `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`, todos tirados do painel do projeto novo (Project Settings → API e Database). No projeto novo, confira em Authentication → URL Configuration o endereço do site e os de retorno do login. Depois, faça o deploy da API e da web e entre com uma conta para conferir. Sem isso, o login continua no projeto antigo e as sessões não batem com o banco novo.
- Se o projeto mudou, atualize **também o segredo `SUPABASE_DB_URL` do repositório privado** (no seu computador: `gh secret set SUPABASE_DB_URL --repo GabrielBotelhoeng/fincontrol-backups`, colando a URL do pooler de sessão do projeto novo quando ele pedir). Sem isso, o backup diário e o teste semanal continuariam copiando e conferindo o banco **antigo**, e a produção nova ficaria sem backup. Depois, confira com uma **cópia avulsa**, que não substitui a Release do dia (a cópia de antes do incidente precisa continuar lá): `gh workflow run backup-diario --repo GabrielBotelhoeng/fincontrol-backups -f sufixo=pos-troca`, espere ficar verde e apague a avulsa quando não precisar mais (`gh release delete backup-AAAA-MM-DD-pos-troca --cleanup-tag --repo GabrielBotelhoeng/fincontrol-backups`). Regra deste guia: **toda rodada manual do `backup-diario` leva um `sufixo`**; só o agendamento das 03:00 escreve a Release do dia.
- Apague os arquivos descriptografados (`*.sql`, `verificacao.dump`, `contagens.json`) e o `chave-age.txt` temporário.
- Registre o incidente e a restauração no `docs/HANDOFF.md`.
