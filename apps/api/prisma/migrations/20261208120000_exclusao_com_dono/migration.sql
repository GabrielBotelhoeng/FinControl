-- Sub-projeto 25 (CodeRabbit PR #49): cada exclusão de conta tem um dono. Só acrescenta: as linhas antigas valem como
-- marcas sem dono (a rotina diária pode assumi-las) e nenhuma linha existente muda.
ALTER TABLE "deleted_users"
    -- Quem está apagando agora (o DELETE /me ou uma rodada da rotina) e até quando a posse vale.
    ADD COLUMN "claim_id" UUID,
    ADD COLUMN "claimed_until" TIMESTAMPTZ,
    -- Tentativas e a última delas: quem falha vai para o fim da fila, sem mudar a data da exclusão.
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "last_attempt_at" TIMESTAMPTZ;
