import type { UpdateProfileInput } from '@fincontrol/shared';
import type { Db } from '../../infra/prisma';
import type { DbClient } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';

/** Quanto tempo uma tentativa de exclusão é dona da conta: bem mais que o Mercado Pago (10 s) e o Auth juntos. */
const CLAIM_MINUTES = 10;

export function createProfileRepository(db: Db) {
  return {
    find(userId: string) {
      return db.profile.findUnique({ where: { id: userId } });
    },
    update(userId: string, data: UpdateProfileInput) {
      return db.profile.update({ where: { id: userId }, data });
    },
    /** Assistente com IA (A5): quando aceitou, ou `null` para retirar. */
    async setAiConsent(userId: string, at: Date | null) {
      await db.profile.update({ where: { id: userId }, data: { aiConsentAt: at } });
    },
    /**
     * Apaga o perfil (cascata para todos os dados). A marca em `deleted_users` já foi gravada na admissão da exclusão
     * (`claimDeletion`): com `remember`, ela fica, e um token antigo, ainda válido, não recria o perfil (auditoria
     * final, LGPD); sem (a limpeza da demo, cujos tokens já expiraram), sai junto, na mesma transação.
     */
    async delete(userId: string, remember = true) {
      await db.$transaction(async (tx) => {
        await lockProfile(tx, userId);
        if (remember) await tx.deletedUser.createMany({ data: [{ id: userId }], skipDuplicates: true });
        else await tx.deletedUser.deleteMany({ where: { id: userId } });
        await tx.profile.deleteMany({ where: { id: userId } });
      });
    },
    /**
     * Passo A de toda exclusão (DELETE /me e rotina diária): sob a mesma trava da criação, da exclusão e da cortesia,
     * confere `stillDue` e lembra o id (`deleted_users`) num commit próprio, tomando a posse da tentativa por
     * `CLAIM_MINUTES` (CodeRabbit PR #49). Devolve o id da posse e se a marca é nova (`fresh`) ou herdada de uma
     * exclusão anterior (que pode já ter apagado o Auth), ou `null` se não vale mais ou se outra tentativa ainda é dona
     * (posse em dia). Uma marca sem dono ou com a posse vencida é assumida, e as tentativas somam.
     */
    async claimDeletion(userId: string, stillDue: (tx: DbClient) => Promise<boolean>): Promise<{ claimId: string; fresh: boolean } | null> {
      return db.$transaction(async (tx) => {
        await lockProfile(tx, userId);
        if (!(await stillDue(tx))) return null;
        // `xmax = 0`: a linha acabou de ser inserida (marca nova), não atualizada (herdada).
        const rows = await tx.$queryRaw<{ claimId: string; fresh: boolean }[]>`
          INSERT INTO "deleted_users" ("id", "deleted_at", "claim_id", "claimed_until", "attempts", "last_attempt_at")
          VALUES (${userId}::uuid, now(), gen_random_uuid(), now() + make_interval(mins => ${CLAIM_MINUTES}::int), 1, now())
          ON CONFLICT ("id") DO UPDATE
            SET "claim_id" = EXCLUDED."claim_id", "claimed_until" = EXCLUDED."claimed_until",
                "attempts" = "deleted_users"."attempts" + 1, "last_attempt_at" = now()
            WHERE "deleted_users"."claimed_until" IS NULL OR "deleted_users"."claimed_until" < now()
          RETURNING "claim_id"::text AS "claimId", (xmax = 0) AS "fresh"`;
        return rows[0] ?? null;
      });
    },
    /**
     * Desfaz a admissão quando a exclusão para antes do Auth (ou nele): a pessoa ainda existe e precisa poder voltar.
     * Só o dono da tentativa desfaz; a marca de outra tentativa fica (CodeRabbit PR #49).
     */
    async releaseClaim(userId: string, claimId: string) {
      await db.deletedUser.deleteMany({ where: { id: userId, claimId } });
    },
    /**
     * A tentativa falhou depois da admissão: a marca fica e a posse vira espera. `retryAfterMinutes` 0 libera já (a
     * pessoa parou nos dados; a rotina assume); a rotina espera a rodada seguinte, e quem falhou vai para o
     * fim da fila, para as outras contas andarem (CodeRabbit PR #49).
     */
    async dropClaim(userId: string, claimId: string, retryAfterMinutes: number) {
      await db.$executeRaw`
        UPDATE "deleted_users"
        SET "claimed_until" = CASE WHEN ${retryAfterMinutes}::int > 0 THEN now() + make_interval(mins => ${retryAfterMinutes}::int) ELSE NULL END
        WHERE "id" = ${userId}::uuid AND "claim_id" = ${claimId}::uuid`;
    },
  };
}

export type ProfileRepository = ReturnType<typeof createProfileRepository>;
