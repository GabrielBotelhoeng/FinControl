# Backup diário do banco (sub-projeto 23) — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** cópia diária, criptografada e testada do banco de produção do FinControl, guardada 30 dias num repositório privado.

**Architecture:** um repositório privado novo (`GabrielBotelhoeng/fincontrol-backups`) com scripts bash pequenos e dois workflows do GitHub Actions: o diário (dump → contagens → tar → `age` → Release → limpeza) e o semanal (baixa a última Release → descriptografa → restaura num Postgres temporário → compara contagens). O repositório público ganha só a spec, este plano e o passo a passo de restauração.

**Tech Stack:** bash, Supabase CLI (`supabase db dump`), `pg_dump`/`pg_restore`/`psql` 17, `age`, `jq`, `gh`, GitHub Actions (ubuntu-24.04).

**Spec:** `docs/superpowers/specs/2026-12-01-fincontrol-sp23-backup-diario-design.md` (B1–B7 e critérios de aceite 1–7).

## Desvios da implementação (o código real está no repositório privado)

Este plano descreve o ponto de partida. A implementação mudou nestes pontos, por achados da execução real e da revisão do PR #47; o repositório privado `GabrielBotelhoeng/fincontrol-backups` é a referência:

- **Mesmo instante:** o `backup.sh` abre uma transação `REPEATABLE READ`, exporta o snapshot (`pg_export_snapshot`) e o `pg_dump --snapshot` e as contagens leem dele (`1108953`).
- **Cópia avulsa:** o `backup-diario` aceita o input opcional `sufixo` (`workflow_dispatch`, só `[a-z0-9-]`, até 40 caracteres). Ele gera `fincontrol-AAAA-MM-DD-<sufixo>.tar.gz.age`, que o `publish.sh` publica como `backup-AAAA-MM-DD-<sufixo>`, sem tocar na Release do dia. A limpeza (`prune.sh`) e a escolha da cópia (`scripts/latest-backup-tag.sh`, usado pelo teste semanal e pelo ensaio) aceitam só `backup-AAAA-MM-DD` exato (`de62bdf`).
- **Erros da restauração:** o `restore-check.sh` reprova qualquer `pg_restore: error:` fora de `scripts/pg-restore-esperados.txt` (hoje só `schema "public" already exists`), e o `compare-counts.sh` valida cada arquivo com `jq -e 'type == "object"'` antes de comparar (`de62bdf`).
- **Ensaio agendado:** o `ensaio-restauracao` roda também aos domingos, 09:00 UTC (`de62bdf`).
- **Logs:** a saída da CLI do Supabase é escondida e as URLs são mascaradas nos erros (`231eab8`).
- **CLI fixa:** Supabase CLI 3.5.0 (a 3 trocou `config.toml` por `config.jsonc`; o `latest` estourava o limite da API do GitHub) (`995d848`, `994882a`).
- **Storage:** `scripts/ajustar-data-sql.sh` tira do `data.sql` o bloco de `storage.buckets_vectors`, que a restauração oficial recusa (`7850b4d`).

## Global Constraints

- Backup diário às 06:00 UTC; guarda 30 dias (B1).
- Tudo de backup mora em `GabrielBotelhoeng/fincontrol-backups` (privado). O repositório público não recebe segredo, URL de banco, dump nem log de backup (B2).
- Nada sai do runner sem `age`; o arquivo sem criptografia nunca é gravado fora do diretório temporário (B3).
- A cópia traz `public`, `auth.users` e `auth.identities` (B4).
- Teste de restauração aos domingos, 08:00 UTC, num Postgres da mesma versão principal do Supabase (B5). O plano assume 17; a Task 4 confirma.
- Nenhum `set -x`, `echo` de variável sensível nem URL de banco em log (critério 6).
- **Dump de produção nunca vai para a máquina local.** Os testes locais usam Postgres descartáveis em Docker (portas 55432 e 55433) com dados fictícios; nunca o banco de dev (5435).
- Commits convencionais citando o sub-projeto 23. No repositório público: sem push (o DevOps faz PR e merge). No privado: push direto na `main` dele (infraestrutura isolada, criação autorizada pelo usuário).

## Review Focus

1. **Dump que falha no meio e mesmo assim "dá certo"** (pipe sem `pipefail`, arquivo vazio publicado). Esperado: o script falha e nada é gravado em `OUT_DIR`. Teste na Task 2 (cenário 2, banco inexistente).
2. **Chave pública ausente ou inválida.** Esperado: falha sem arquivo parcial nem cópia aberta. Teste na Task 2 (cenário 3).
3. **Duas execuções no mesmo dia** (agendada e manual): a Release `backup-AAAA-MM-DD` já existe. Esperado: o arquivo é substituído, sem erro. Teste na Task 4 (`publish.sh` duas vezes).
4. **Limpeza apagando o que não deve** (Releases fora do padrão, ou a de exatamente 30 dias). Esperado: apaga só `backup-*` com data anterior ao corte. Teste na Task 4 (`prune.sh`).
5. **Segredo em log.** Esperado: nenhuma URL de banco nem chave na saída. Teste na Task 4 (busca no log da primeira execução real).

---

## Estrutura de arquivos

Repositório privado `fincontrol-backups` (clone local em `C:/Users/botel/OneDrive/Desktop/fincontrol-backups`):

| Arquivo | Responsabilidade |
|---|---|
| `scripts/counts.sql` | Contagem exata de cada tabela de `public` + `auth.users` + `auth.identities`, como um objeto JSON. |
| `scripts/compare-counts.sh` | Compara dois `contagens.json`; sai com 1 e mostra a diferença se não baterem. |
| `scripts/backup.sh` | Dump (trio da CLI + dump de verificação) + contagens + tar + `age`. |
| `scripts/restore-check.sh` | Descriptografa, restaura num Postgres vazio e compara as contagens. |
| `scripts/publish.sh` | Cria ou atualiza a Release do dia. |
| `scripts/prune.sh` | Apaga Releases `backup-*` com mais de 30 dias. |
| `tests/*.test.sh` | Testes locais de cada script. |
| `tests/fixtures/seed.sql` | Banco fictício com `public` e um `auth` mínimo. |
| `tests/bin/gh` | `gh` falso para testar `publish.sh` e `prune.sh` sem rede. |
| `.github/workflows/backup.yml` | Diário. |
| `.github/workflows/restore-check.yml` | Semanal. |
| `.github/workflows/ensaio-restauracao.yml` | Ensaio do método oficial de restauração (Task 5); manual e agendado aos domingos, 09:00 UTC. |
| `README.md` | O que é, segredos e variáveis, link para o passo a passo. |

Repositório público (floor "SP23 Backup", branch `feat/backup-diario`): `docs/operacao/restaurar-backup.md` (B7) e a seção do sub-projeto 23 no topo de `docs/HANDOFF.md`.

Ferramentas na máquina para os testes locais (Git Bash): Docker, `psql`/`pg_dump`/`pg_restore` 17 no PATH, `jq`, `age`/`age-keygen`, GNU `date` (o do Git Bash). Se faltar `psql` 17 no Windows, rode cada teste dentro de `docker run --rm -v "$PWD":/w -w /w --network host postgres:17 bash -c 'apt-get update -qq && apt-get install -y -qq jq age >/dev/null && bash tests/<teste>.sh'` (nesse caso os `docker run` internos do teste viram Postgres já iniciados pelo executor; ajuste só o arranque, nunca as asserções).

---

### Task 1: Repositório privado, contagens e comparação

**Files:**
- Create: `scripts/counts.sql`, `scripts/compare-counts.sh`, `tests/compare-counts.test.sh`, `tests/fixtures/seed.sql`, `tests/counts.test.sh`, `README.md`

**Interfaces:**
- Produces: `psql "$URL" -X -q -t -A -v ON_ERROR_STOP=1 -f scripts/counts.sql` imprime uma linha JSON `{"auth.identities": N, "auth.users": N, "public.<tabela>": N, ...}`. `scripts/compare-counts.sh <esperado.json> <obtido.json>` → exit 0 se iguais (ordem das chaves não importa); exit 1 e `diff` na saída de erro se não.

- [x] **Step 1: Criar o repositório privado e o clone**

```bash
gh repo create GabrielBotelhoeng/fincontrol-backups --private --description "Backups criptografados do FinControl (sub-projeto 23)"
git clone https://github.com/GabrielBotelhoeng/fincontrol-backups.git C:/Users/botel/OneDrive/Desktop/fincontrol-backups
```

Expected: `gh repo view GabrielBotelhoeng/fincontrol-backups --json visibility --jq .visibility` → `PRIVATE`.

- [x] **Step 2: Escrever o teste do comparador**

`tests/compare-counts.test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; cmp="$here/../scripts/compare-counts.sh"
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
echo '{"public.a": 2, "auth.users": 1}' > "$t/x.json"
echo '{"auth.users": 1, "public.a": 2}' > "$t/y.json"
echo '{"auth.users": 1, "public.a": 3}' > "$t/z.json"
"$cmp" "$t/x.json" "$t/y.json" || { echo "FALHOU: iguais em outra ordem deviam passar"; exit 1; }
if "$cmp" "$t/x.json" "$t/z.json" 2>/dev/null; then echo "FALHOU: contagem diferente devia falhar"; exit 1; fi
if "$cmp" "$t/x.json" "$t/nao-existe.json" 2>/dev/null; then echo "FALHOU: arquivo ausente devia falhar"; exit 1; fi
echo OK
```

- [x] **Step 3: Rodar e ver falhar**

Run: `bash tests/compare-counts.test.sh` — Expected: erro porque `scripts/compare-counts.sh` não existe.

- [x] **Step 4: Implementar o comparador**

`scripts/compare-counts.sh`:

```bash
#!/usr/bin/env bash
# Compara as contagens gravadas no backup com as do banco restaurado (sub-projeto 23, B5).
set -euo pipefail
expected="$1"; actual="$2"
if ! diff <(jq -S . "$expected") <(jq -S . "$actual") >&2; then
  echo "As contagens não batem (esquerda: backup; direita: restaurado)." >&2
  exit 1
fi
```

`chmod +x scripts/*.sh tests/*.sh` (e `git update-index --chmod=+x` nos arquivos, por ser Windows). Run: `bash tests/compare-counts.test.sh` — Expected: `OK`.

- [x] **Step 5: Banco fictício e teste das contagens**

`tests/fixtures/seed.sql`:

```sql
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE TABLE auth.identities (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id));
CREATE TABLE auth.sessions (id uuid PRIMARY KEY); -- fica fora da contagem (só users e identities entram)
CREATE TABLE public.accounts (id uuid PRIMARY KEY, user_id uuid, name text);
CREATE TABLE public.transactions (id uuid PRIMARY KEY, account_id uuid REFERENCES public.accounts(id), amount bigint);
INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-000000000001', 'a@exemplo.com'), ('00000000-0000-0000-0000-000000000002', 'b@exemplo.com');
INSERT INTO auth.identities VALUES ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001');
INSERT INTO auth.sessions VALUES ('00000000-0000-0000-0000-0000000000f1');
INSERT INTO public.accounts VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000001', 'Conta');
INSERT INTO public.transactions SELECT gen_random_uuid(), '00000000-0000-0000-0000-0000000000b1', g FROM generate_series(1, 3) g;
```

`tests/counts.test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
docker rm -f fc-bkp-test >/dev/null 2>&1 || true
docker run -d --name fc-bkp-test -e POSTGRES_PASSWORD=teste -p 55432:5432 postgres:17-alpine >/dev/null
trap 'docker rm -f fc-bkp-test >/dev/null' EXIT
URL=postgresql://postgres:teste@localhost:55432/postgres
until docker exec fc-bkp-test pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f "$here/fixtures/seed.sql"
got="$(psql "$URL" -X -q -t -A -v ON_ERROR_STOP=1 -f "$here/../scripts/counts.sql")"
want='{"auth.identities": 1, "auth.users": 2, "public.accounts": 1, "public.transactions": 3}'
[ "$(jq -cS . <<<"$got")" = "$(jq -cS . <<<"$want")" ] || { echo "FALHOU: $got"; exit 1; }
echo OK
```

Run: `bash tests/counts.test.sh` — Expected: falha porque `scripts/counts.sql` não existe.

- [x] **Step 6: Implementar as contagens**

`scripts/counts.sql`:

```sql
-- Contagem EXATA de cada tabela de public e de auth.users/auth.identities (sub-projeto 23, B5).
-- query_to_xml roda um count(*) por tabela sem precisar de PL/pgSQL.
SELECT coalesce(jsonb_object_agg(t.table_schema || '.' || t.table_name,
         (xpath('/row/n/text()',
                query_to_xml(format('SELECT count(*) AS n FROM %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint),
       '{}'::jsonb)
FROM information_schema.tables t
WHERE t.table_type = 'BASE TABLE'
  AND (t.table_schema = 'public' OR (t.table_schema = 'auth' AND t.table_name IN ('users', 'identities')));
```

Run: `bash tests/counts.test.sh` — Expected: `OK`.

- [x] **Step 7: README e commit**

`README.md`: o que é (backups criptografados do FinControl, sub-projeto 23), os segredos (`SUPABASE_DB_URL`, `AGE_KEY`), a variável `AGE_RECIPIENT`, os workflows e "restauração: `docs/operacao/restaurar-backup.md` no repositório FinControl". Nenhum valor real.

```bash
git add -A && git commit -m "feat: contagens exatas e comparador do backup (sub-projeto 23)" && git push origin main
```

---

### Task 2: Script de backup

**Files:**
- Create: `scripts/backup.sh`, `tests/backup.test.sh`

**Interfaces:**
- Consumes: `scripts/counts.sql` (Task 1).
- Produces: `DB_URL=<url> AGE_RECIPIENT=<age1...> OUT_DIR=<dir> [DATE=AAAA-MM-DD] [SUPABASE_DUMP=1|0] scripts/backup.sh` → cria só `"$OUT_DIR/fincontrol-$DATE.tar.gz.age"`. Dentro do tar: `roles.sql`, `schema.sql`, `data.sql` (quando `SUPABASE_DUMP=1`, o padrão), `verificacao.dump` (formato custom do `pg_dump`, `public` + `auth`) e `contagens.json`.

- [x] **Step 1: Escrever o teste**

`tests/backup.test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."
t="$(mktemp -d)"
docker rm -f fc-bkp-test >/dev/null 2>&1 || true
docker run -d --name fc-bkp-test -e POSTGRES_PASSWORD=teste -p 55432:5432 postgres:17-alpine >/dev/null
trap 'docker rm -f fc-bkp-test >/dev/null; rm -rf "$t"' EXIT
URL=postgresql://postgres:teste@localhost:55432/postgres
until docker exec fc-bkp-test pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f "$here/fixtures/seed.sql"
age-keygen -o "$t/chave.txt" 2>/dev/null
recipient="$(age-keygen -y "$t/chave.txt")"

# 1) Caminho feliz: só o .age sai; ele não abre sem a chave e abre com ela.
DB_URL="$URL" AGE_RECIPIENT="$recipient" OUT_DIR="$t/out" DATE=2026-12-01 SUPABASE_DUMP=0 "$root/scripts/backup.sh"
[ "$(ls "$t/out")" = "fincontrol-2026-12-01.tar.gz.age" ] || { echo "FALHOU: saída inesperada: $(ls "$t/out")"; exit 1; }
if tar -tzf "$t/out/fincontrol-2026-12-01.tar.gz.age" >/dev/null 2>&1; then echo "FALHOU: abriu sem a chave"; exit 1; fi
mkdir "$t/aberto"
age -d -i "$t/chave.txt" "$t/out/fincontrol-2026-12-01.tar.gz.age" | tar -xzf - -C "$t/aberto"
echo '{"auth.identities": 1, "auth.users": 2, "public.accounts": 1, "public.transactions": 3}' > "$t/esperado.json"
"$root/scripts/compare-counts.sh" "$t/esperado.json" "$t/aberto/contagens.json"
pg_restore --list "$t/aberto/verificacao.dump" | grep -q 'TABLE DATA auth users' || { echo "FALHOU: auth.users fora do dump"; exit 1; }

# 2) Banco inexistente: falha e não deixa nada.
if DB_URL=postgresql://postgres:teste@localhost:55432/nao_existe AGE_RECIPIENT="$recipient" OUT_DIR="$t/out2" SUPABASE_DUMP=0 "$root/scripts/backup.sh" 2>/dev/null; then echo "FALHOU: banco inexistente passou"; exit 1; fi
[ -z "$(ls -A "$t/out2" 2>/dev/null)" ] || { echo "FALHOU: sobrou arquivo com banco inexistente"; exit 1; }

# 3) Chave pública inválida: falha e não deixa nada (nem arquivo parcial).
if DB_URL="$URL" AGE_RECIPIENT=age1invalida OUT_DIR="$t/out3" SUPABASE_DUMP=0 "$root/scripts/backup.sh" 2>/dev/null; then echo "FALHOU: chave inválida passou"; exit 1; fi
[ -z "$(ls -A "$t/out3" 2>/dev/null)" ] || { echo "FALHOU: sobrou arquivo com chave inválida"; exit 1; }
echo OK
```

O `SUPABASE_DUMP=0` existe porque o `supabase db dump` depende de papéis e schemas do Supabase que um Postgres puro não tem; o trio da CLI é exercitado contra a produção na Task 4 e restaurado no ensaio da Task 5.

- [x] **Step 2: Rodar e ver falhar**

Run: `bash tests/backup.test.sh` — Expected: falha porque `scripts/backup.sh` não existe.

- [x] **Step 3: Implementar**

`scripts/backup.sh`:

```bash
#!/usr/bin/env bash
# Backup diário do banco do FinControl (sub-projeto 23). Nada sem criptografia sai do diretório temporário (B3).
set -euo pipefail
: "${DB_URL:?defina DB_URL}" "${AGE_RECIPIENT:?defina AGE_RECIPIENT}" "${OUT_DIR:?defina OUT_DIR}"
DATE="${DATE:-$(date -u +%F)}"
SUPABASE_DUMP="${SUPABASE_DUMP:-1}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
target="$OUT_DIR/fincontrol-$DATE.tar.gz.age"
trap 'rm -rf "$work"' EXIT

files=(verificacao.dump contagens.json)
if [ "$SUPABASE_DUMP" = "1" ]; then
  # Formato que o Supabase documenta para restaurar um projeto (papéis, estrutura e dados).
  supabase db dump --db-url "$DB_URL" -f "$work/roles.sql" --role-only
  supabase db dump --db-url "$DB_URL" -f "$work/schema.sql"
  supabase db dump --db-url "$DB_URL" -f "$work/data.sql" --data-only --use-copy
  files=(roles.sql schema.sql data.sql "${files[@]}")
fi
# Dump de verificação (public + auth) e contagens do MESMO instante do banco (B5): uma sessão psql aberta
# exporta o snapshot (BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot()); o
# pg_dump lê dele com --snapshot e as contagens rodam na mesma transação. Sem isso, um cadastro no meio do
# backup desencontra contagem e dump (achado no ensaio de 2026-12-02; implementado no commit 1108953 do privado).
coproc SNAP { psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1; }
echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();' >&"${SNAP[1]}"
read -r -t 120 snapshot <&"${SNAP[0]}"
pg_dump "$DB_URL" --snapshot="$snapshot" --format=custom --no-owner --no-privileges --schema=public --schema=auth --file "$work/verificacao.dump"
printf '\i %s\n' "$here/counts.sql" >&"${SNAP[1]}"; read -r -t 600 counts <&"${SNAP[0]}"
printf '%s\n' "$counts" > "$work/contagens.json"; echo 'COMMIT;' >&"${SNAP[1]}"

for f in "${files[@]}"; do
  [ -s "$work/$f" ] || { echo "Arquivo vazio no backup: $f" >&2; exit 1; }
done
jq -e 'has("auth.users") and has("auth.identities")' "$work/contagens.json" >/dev/null \
  || { echo "A contagem não tem auth.users e auth.identities" >&2; exit 1; }

mkdir -p "$OUT_DIR"
if ! tar -C "$work" -czf - "${files[@]}" | age -r "$AGE_RECIPIENT" -o "$target"; then
  rm -f "$target"
  echo "Falha ao empacotar ou criptografar" >&2
  exit 1
fi
echo "Backup criado: $(basename "$target")"
```

- [x] **Step 4: Rodar e ver passar**

Run: `bash tests/backup.test.sh` — Expected: `OK` (os três cenários).

- [x] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: script de backup com pg_dump, contagens e age (sub-projeto 23)" && git push origin main
```

---

### Task 3: Script de teste de restauração

**Files:**
- Create: `scripts/restore-check.sh`, `tests/restore-check.test.sh`

**Interfaces:**
- Consumes: `scripts/counts.sql`, `scripts/compare-counts.sh` (Task 1); arquivo gerado por `scripts/backup.sh` (Task 2).
- Produces: `AGE_KEY_FILE=<chave> ARCHIVE=<arquivo.age> CHECK_DB_URL=<postgres vazio> scripts/restore-check.sh` → exit 0 se a restauração bate com as contagens do backup; exit 1 se não (ou se a cópia não abre).

- [x] **Step 1: Escrever o teste**

`tests/restore-check.test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."
t="$(mktemp -d)"
for n in fc-bkp-test fc-bkp-check; do docker rm -f $n >/dev/null 2>&1 || true; done
docker run -d --name fc-bkp-test -e POSTGRES_PASSWORD=teste -p 55432:5432 postgres:17-alpine >/dev/null
docker run -d --name fc-bkp-check -e POSTGRES_PASSWORD=teste -p 55433:5432 postgres:17-alpine >/dev/null
trap 'docker rm -f fc-bkp-test fc-bkp-check >/dev/null; rm -rf "$t"' EXIT
SRC=postgresql://postgres:teste@localhost:55432/postgres
CHECK=postgresql://postgres:teste@localhost:55433/postgres
for n in fc-bkp-test fc-bkp-check; do until docker exec $n pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; done
psql "$SRC" -X -q -v ON_ERROR_STOP=1 -f "$here/fixtures/seed.sql"
age-keygen -o "$t/chave.txt" 2>/dev/null; recipient="$(age-keygen -y "$t/chave.txt")"
DB_URL="$SRC" AGE_RECIPIENT="$recipient" OUT_DIR="$t/out" DATE=2026-12-01 SUPABASE_DUMP=0 "$root/scripts/backup.sh"
reset_check() { psql "$CHECK" -X -q -c 'DROP SCHEMA IF EXISTS auth CASCADE' -c 'DROP SCHEMA public CASCADE' -c 'CREATE SCHEMA public'; }

# 1) Cópia íntegra: passa.
AGE_KEY_FILE="$t/chave.txt" ARCHIVE="$t/out/fincontrol-2026-12-01.tar.gz.age" CHECK_DB_URL="$CHECK" "$root/scripts/restore-check.sh"

# 2) Contagem adulterada (critério 4): falha.
reset_check
mkdir "$t/adulterado"
age -d -i "$t/chave.txt" "$t/out/fincontrol-2026-12-01.tar.gz.age" | tar -xzf - -C "$t/adulterado"
jq '."public.transactions" = 99' "$t/adulterado/contagens.json" > "$t/c.json" && mv "$t/c.json" "$t/adulterado/contagens.json"
tar -C "$t/adulterado" -czf - verificacao.dump contagens.json | age -r "$recipient" -o "$t/adulterado.age"
if AGE_KEY_FILE="$t/chave.txt" ARCHIVE="$t/adulterado.age" CHECK_DB_URL="$CHECK" "$root/scripts/restore-check.sh" 2>/dev/null; then
  echo "FALHOU: contagem adulterada passou"; exit 1
fi

# 3) Chave errada: falha.
reset_check
age-keygen -o "$t/outra.txt" 2>/dev/null
if AGE_KEY_FILE="$t/outra.txt" ARCHIVE="$t/out/fincontrol-2026-12-01.tar.gz.age" CHECK_DB_URL="$CHECK" "$root/scripts/restore-check.sh" 2>/dev/null; then
  echo "FALHOU: chave errada passou"; exit 1
fi
echo OK
```

- [x] **Step 2: Rodar e ver falhar**

Run: `bash tests/restore-check.test.sh` — Expected: falha porque `scripts/restore-check.sh` não existe.

- [x] **Step 3: Implementar**

`scripts/restore-check.sh`:

```bash
#!/usr/bin/env bash
# Teste semanal de restauração (sub-projeto 23, B5): a cópia abre, restaura e as contagens batem.
set -euo pipefail
: "${AGE_KEY_FILE:?}" "${ARCHIVE:?}" "${CHECK_DB_URL:?}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

age -d -i "$AGE_KEY_FILE" "$ARCHIVE" | tar -xzf - -C "$work"
[ -s "$work/verificacao.dump" ] && [ -s "$work/contagens.json" ] || { echo "Cópia incompleta" >&2; exit 1; }

# O Supabase guarda extensões no schema "extensions"; sem ele, defaults que usam essas funções não restauram.
psql "$CHECK_DB_URL" -X -q -v ON_ERROR_STOP=1 \
  -c 'CREATE SCHEMA IF NOT EXISTS extensions' \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions' \
  -c 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions'
# Objetos próprios do Supabase (papéis, funções do auth) podem não existir num Postgres puro: o pg_restore
# reclama deles e continua. Quem decide se a cópia vale são as contagens, logo abaixo.
if ! pg_restore --no-owner --no-privileges --dbname "$CHECK_DB_URL" "$work/verificacao.dump" 2> "$work/avisos.txt"; then
  echo "pg_restore terminou com $(grep -ci 'error' "$work/avisos.txt" || true) avisos; a contagem decide." >&2
fi

psql "$CHECK_DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -f "$here/counts.sql" > "$work/restauradas.json"
"$here/compare-counts.sh" "$work/contagens.json" "$work/restauradas.json"
echo "Restauração conferida: $(jq 'length' "$work/contagens.json") tabelas com as contagens do backup."
```

- [x] **Step 4: Rodar e ver passar**

Run: `bash tests/restore-check.test.sh` — Expected: `OK`.

- [x] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: teste de restauração com comparação das contagens (sub-projeto 23)" && git push origin main
```

---

### Task 4: Publicação, limpeza, workflows e primeira execução real

**Files:**
- Create: `scripts/publish.sh`, `scripts/prune.sh`, `tests/bin/gh`, `tests/publish-prune.test.sh`, `.github/workflows/backup.yml`, `.github/workflows/restore-check.yml`

**Interfaces:**
- Consumes: `scripts/backup.sh` (Task 2), `scripts/restore-check.sh` (Task 3).
- Produces: `scripts/publish.sh <dir>` (Release `backup-AAAA-MM-DD` criada, ou o arquivo substituído se ela já existe); `[KEEP_DAYS=30] [TODAY=AAAA-MM-DD] scripts/prune.sh` (apaga `backup-*` com data anterior a `TODAY - KEEP_DAYS`).

- [x] **Step 1: `gh` falso e teste**

`tests/bin/gh` (registra as chamadas em `$GH_LOG`; finge que existem as Releases de `$GH_RELEASES`):

```bash
#!/usr/bin/env bash
echo "gh $*" >> "$GH_LOG"
case "$1 $2" in
  "release list") printf '%s\n' $GH_RELEASES ;;
  "release view") printf '%s\n' $GH_RELEASES | grep -qx "$3" ;;
  *) exit 0 ;;
esac
```

`tests/publish-prune.test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
export PATH="$here/bin:$PATH" GH_LOG="$t/log"
mkdir "$t/out"; echo x > "$t/out/fincontrol-2026-12-01.tar.gz.age"

# publish: a primeira vez cria; a segunda (mesmo dia) substitui com --clobber (Review Focus 3).
GH_RELEASES="" "$root/scripts/publish.sh" "$t/out"
grep -q 'gh release create backup-2026-12-01 .*fincontrol-2026-12-01.tar.gz.age' "$t/log" || { echo "FALHOU: não criou"; exit 1; }
GH_RELEASES="backup-2026-12-01" "$root/scripts/publish.sh" "$t/out"
grep -q 'gh release upload backup-2026-12-01 .*--clobber' "$t/log" || { echo "FALHOU: não substituiu"; exit 1; }

# prune: corte em 2026-11-01 (30 dias antes de 2026-12-01) (Review Focus 4).
: > "$t/log"
GH_RELEASES="backup-2026-10-31 backup-2026-11-01 backup-2026-11-30 v1.0 backup-teste" TODAY=2026-12-01 KEEP_DAYS=30 "$root/scripts/prune.sh"
grep -q 'release delete backup-2026-10-31' "$t/log" || { echo "FALHOU: não apagou a antiga"; exit 1; }
if grep -Eq 'release delete (backup-2026-11-01|backup-2026-11-30|v1.0|backup-teste)' "$t/log"; then echo "FALHOU: apagou o que não devia"; cat "$t/log"; exit 1; fi
echo OK
```

- [x] **Step 2: Rodar e ver falhar**

Run: `bash tests/publish-prune.test.sh` — Expected: falha (scripts ausentes).

- [x] **Step 3: Implementar publicação e limpeza**

`scripts/publish.sh`:

```bash
#!/usr/bin/env bash
# Publica a cópia do dia como Release (sub-projeto 23). Rodar duas vezes no mesmo dia substitui o arquivo.
set -euo pipefail
file="$(ls "$1"/fincontrol-*.tar.gz.age)"
date="${file##*/fincontrol-}"; date="${date%.tar.gz.age}"
tag="backup-$date"
if gh release view "$tag" >/dev/null 2>&1; then
  gh release upload "$tag" "$file" --clobber
else
  gh release create "$tag" "$file" --title "Backup $date" --notes "Cópia criptografada com age (sub-projeto 23)."
fi
```

`scripts/prune.sh`:

```bash
#!/usr/bin/env bash
# Apaga as cópias com mais de KEEP_DAYS dias (sub-projeto 23, B1). Só toca em tags backup-AAAA-MM-DD.
set -euo pipefail
today="${TODAY:-$(date -u +%F)}"
cutoff="$(date -u -d "$today - ${KEEP_DAYS:-30} days" +%F)"
gh release list --limit 200 --json tagName --jq '.[].tagName' \
  | { grep -E '^backup-[0-9]{4}-[0-9]{2}-[0-9]{2}$' || true; } \
  | while read -r tag; do
      if [[ "${tag#backup-}" < "$cutoff" ]]; then gh release delete "$tag" --yes --cleanup-tag; fi
    done
```

Run: `bash tests/publish-prune.test.sh` — Expected: `OK`.

- [x] **Step 4: Confirmar a versão do Postgres do Supabase**

Pedir ao Orquestrador que o usuário rode no terminal dele (a URL não passa pelo chat): `! psql "<URL do pooler de sessão>" -X -t -c 'show server_version'`. Se a versão principal não for 17, trocar `17` pela versão dela em `postgresql-client-17`, `/usr/lib/postgresql/17/bin` e `postgres:17` nos workflows abaixo e em `postgres:17-alpine` nos testes, e rodar os testes de novo.

- [x] **Step 5: Workflows**

`.github/workflows/backup.yml`:

```yaml
name: backup-diario
on:
  schedule:
    - cron: '0 6 * * *' # 03:00 de Brasília (B1)
  workflow_dispatch:
permissions:
  contents: write
concurrency: backup
jobs:
  backup:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: supabase/setup-cli@v1
        with:
          version: latest
      - name: Cliente do Postgres 17, age e jq
        run: |
          sudo install -d /usr/share/postgresql-common/pgdg
          sudo curl -fsSo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
          echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
          sudo apt-get update -qq
          sudo apt-get install -y -qq postgresql-client-17 age jq
          echo /usr/lib/postgresql/17/bin >> "$GITHUB_PATH"
      - name: Backup
        env:
          DB_URL: ${{ secrets.SUPABASE_DB_URL }}
          AGE_RECIPIENT: ${{ vars.AGE_RECIPIENT }}
          OUT_DIR: out
        run: scripts/backup.sh
      - name: Publicar
        env:
          GH_TOKEN: ${{ github.token }}
        run: scripts/publish.sh out
      - name: Apagar cópias com mais de 30 dias
        env:
          GH_TOKEN: ${{ github.token }}
        run: scripts/prune.sh
```

`.github/workflows/restore-check.yml`:

```yaml
name: teste-de-restauracao
on:
  schedule:
    - cron: '0 8 * * 0' # domingo, 05:00 de Brasília (B5)
  workflow_dispatch:
permissions:
  contents: read
jobs:
  restore:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_PASSWORD: verificacao
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 5s --health-timeout 5s --health-retries 10
    steps:
      - uses: actions/checkout@v4
      - name: Cliente do Postgres 17, age e jq
        run: |
          sudo install -d /usr/share/postgresql-common/pgdg
          sudo curl -fsSo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
          echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
          sudo apt-get update -qq
          sudo apt-get install -y -qq postgresql-client-17 age jq
          echo /usr/lib/postgresql/17/bin >> "$GITHUB_PATH"
      - name: Baixar a cópia mais recente
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          tag="$(gh release list --limit 50 --json tagName --jq '.[].tagName' | grep -E '^backup-[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort | tail -1 || true)"
          [ -n "$tag" ] || { echo "Nenhuma cópia encontrada" >&2; exit 1; }
          gh release download "$tag" --pattern '*.tar.gz.age' --dir copia
          echo "Testando $tag"
      - name: Restaurar e conferir
        env:
          AGE_KEY: ${{ secrets.AGE_KEY }}
        run: |
          umask 077
          printf '%s\n' "$AGE_KEY" > "$RUNNER_TEMP/chave.txt"
          AGE_KEY_FILE="$RUNNER_TEMP/chave.txt" ARCHIVE="$(ls copia/*.age)" \
            CHECK_DB_URL=postgresql://postgres:verificacao@localhost:5432/postgres scripts/restore-check.sh
```

- [x] **Step 6: Chave e segredos**

Gerar a chave fora de qualquer repositório e entregar ao usuário sem passar pelo chat:

```bash
mkdir -p <pasta-fora-do-onedrive>  # fora do OneDrive e de qualquer repositório
age-keygen -o <pasta-fora-do-onedrive>/chave-age.txt
gh variable set AGE_RECIPIENT --repo GabrielBotelhoeng/fincontrol-backups --body "$(age-keygen -y <pasta-fora-do-onedrive>/chave-age.txt)"
gh secret set AGE_KEY --repo GabrielBotelhoeng/fincontrol-backups < <pasta-fora-do-onedrive>/chave-age.txt
```

Avisar o Orquestrador para pedir ao usuário: (1) copiar o conteúdo de `chave-age.txt` para o gerenciador de senhas e apagar a pasta; (2) gravar `SUPABASE_DB_URL` (pooler de **sessão**, porta 5432, usuário `postgres.ojywswdjhjmwnfhalntl`, com a senha do banco) com `! gh secret set SUPABASE_DB_URL --repo GabrielBotelhoeng/fincontrol-backups`, que pede o valor no terminal dele. Esperar a confirmação antes do Step 7.

- [x] **Step 7: Commit e primeira execução**

```bash
git add -A && git commit -m "feat: workflows do backup diário e do teste semanal de restauração (sub-projeto 23)" && git push origin main
gh workflow run backup-diario --repo GabrielBotelhoeng/fincontrol-backups
```

Esperar terminar (`gh run list --repo GabrielBotelhoeng/fincontrol-backups --workflow backup-diario --limit 1`) e depois `gh workflow run teste-de-restauracao --repo GabrielBotelhoeng/fincontrol-backups`. Expected: os dois verdes; `gh release list --repo GabrielBotelhoeng/fincontrol-backups` mostra `backup-<hoje>`.

- [x] **Step 8: Conferências na produção**

1. **`auth` na cópia (critério 3):** o log do teste de restauração mostra o número de tabelas conferidas, e o `backup.sh` já falha se `auth.users`/`auth.identities` faltarem.
2. **Segredo em log (Review Focus 5, critério 6):** `gh run view <id> --log --repo GabrielBotelhoeng/fincontrol-backups | grep -Eic 'postgres(ql)?://|AGE-SECRET-KEY'` → `0` nos dois workflows.
3. **Mesmo dia duas vezes:** rodar o `backup-diario` de novo; continua verde e a Release do dia tem um arquivo só.
4. **Limpeza (critério 5):** `gh release create backup-2026-10-01 README.md --repo GabrielBotelhoeng/fincontrol-backups --title teste --notes teste`, rodar o `backup-diario` e conferir que `backup-2026-10-01` sumiu.

---

### Task 5: Passo a passo de restauração e ensaio

**Files:**
- Create: `docs/operacao/restaurar-backup.md` (repositório público, floor "SP23 Backup")
- Create: `.github/workflows/ensaio-restauracao.yml` (repositório privado)
- Modify: `docs/HANDOFF.md` (seção do sub-projeto 23 no topo)

- [x] **Step 1: Escrever o passo a passo**

`docs/operacao/restaurar-backup.md`, sem nenhum valor real:

1. **Quando usar:** perda ou corrupção de dados em produção; sempre com aprovação do usuário; antes de restaurar por cima da produção, rodar o `backup-diario` manualmente para guardar o estado atual.
2. **Baixar:** `gh release list --repo GabrielBotelhoeng/fincontrol-backups` e `gh release download backup-AAAA-MM-DD --pattern '*.age' --repo GabrielBotelhoeng/fincontrol-backups`.
3. **Abrir:** `age -d -i chave-age.txt fincontrol-AAAA-MM-DD.tar.gz.age | tar -xzf -` (chave copiada do gerenciador de senhas para um arquivo temporário, apagado no fim).
4. **Restaurar num projeto Supabase** (novo ou o mesmo), pelo método oficial com os três arquivos da CLI: `psql --single-transaction --variable ON_ERROR_STOP=1 --file roles.sql --file schema.sql --command 'SET session_replication_role = replica' --file data.sql --dbname "<URL do pooler de sessão>"`. Conferir o comando na documentação do Supabase ("Backup and restore using the CLI") no dia, porque ele pode mudar.
5. **Conferir:** `psql "<URL>" -X -q -t -A -f scripts/counts.sql > restauradas.json` (do repositório privado) e `scripts/compare-counts.sh contagens.json restauradas.json`.
6. **Depois:** se o projeto mudou, atualizar `DATABASE_URL`/`DIRECT_URL` da API na Vercel; apagar os arquivos descriptografados e a chave temporária.

- [x] **Step 2: Ensaio de ponta a ponta (critério 7), sem trazer a produção para a máquina**

`.github/workflows/ensaio-restauracao.yml` no repositório privado, com `workflow_dispatch` e, depois da revisão do PR #47, também agendado aos domingos às 09:00 UTC (depois do `teste-de-restauracao`): instala Supabase CLI, Postgres 17 client, `age` e `jq` (mesmos passos do `backup.yml`); `supabase init && supabase start` (Supabase local no runner); baixa a cópia mais recente; abre com `AGE_KEY` (passo 3 do documento); roda o comando do passo 4 contra o banco do `supabase start` (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`); roda o passo 5. Rodar uma vez (`gh workflow run ensaio-restauracao`); deve ficar verde. Corrigir o documento com qualquer ajuste que o ensaio exigir.

- [x] **Step 3: HANDOFF e commits**

Repositório privado: `git add -A && git commit -m "feat: ensaio do método oficial de restauração (sub-projeto 23)" && git push origin main`.

Repositório público: seção no topo de `docs/HANDOFF.md` (o que foi feito, onde fica, horários, o que o usuário guardou, link para o passo a passo) e:

```bash
git add docs/operacao/restaurar-backup.md docs/HANDOFF.md
git commit -m "docs: passo a passo de restauração do backup e HANDOFF (sub-projeto 23)"
```
