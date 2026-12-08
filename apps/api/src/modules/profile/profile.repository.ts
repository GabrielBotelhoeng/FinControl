import type { UpdateProfileInput } from '@fincontrol/shared';
import type { Db } from '../../infra/prisma';
import type { DbClient } from '../../infra/prisma';
import { lockProfile } from '../../infra/profile-lock';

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
     * (`markDeletedIf`): com `remember`, ela fica, e um token antigo, ainda válido, não recria o perfil (auditoria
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
     * Passo A da exclusão da rotina das assinaturas (sub-projeto 24): sob a mesma trava da criação, da exclusão e da
     * cortesia, confere de novo com `stillDue` e, se ainda vale, lembra o id (`deleted_users`) num commit próprio, antes
     * do Auth e dos dados. Idempotente. Devolve se a conta segue para a exclusão.
     */
    async markDeletedIf(userId: string, stillDue: (tx: DbClient) => Promise<boolean>): Promise<boolean> {
      return db.$transaction(async (tx) => {
        await lockProfile(tx, userId);
        if (!(await stillDue(tx))) return false;
        await tx.deletedUser.createMany({ data: [{ id: userId }], skipDuplicates: true });
        return true;
      });
    },
    /** Desfaz a admissão quando a exclusão para antes do Auth (ou nele): a pessoa ainda existe e precisa poder voltar. */
    async forgetDeleted(userId: string) {
      await db.deletedUser.deleteMany({ where: { id: userId } });
    },
  };
}

export type ProfileRepository = ReturnType<typeof createProfileRepository>;
