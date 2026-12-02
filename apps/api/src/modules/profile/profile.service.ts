import { notificationPrefs, type ProfileDTO, type ThemePreference, type UpdateProfileInput } from '@fincontrol/shared';
import { NotFoundError } from '../../http/errors';
import type { AuthAdmin } from '../../infra/auth-admin';
import type { DbClient } from '../../infra/prisma';
import type { AuthClaims } from '../../infra/token-verifier';
import type { ProfileRepository } from './profile.repository';
import type { Provisioner } from './provisioning';

type ProfileRecord = { id: string; name: string; isDemo: boolean; theme: ThemePreference; notificationPrefs: unknown };

const toDTO = (p: ProfileRecord, email: string | null): ProfileDTO => ({
  id: p.id, name: p.name, email, isDemo: p.isDemo, theme: p.theme, notificationPrefs: notificationPrefs(p.notificationPrefs),
});

export function createProfileService(deps: { repo: ProfileRepository; provisioner: Provisioner; authAdmin: AuthAdmin }) {
  return {
    async get(claims: AuthClaims): Promise<ProfileDTO> {
      const profile = await deps.repo.find(claims.userId);
      if (!profile) throw new NotFoundError('Perfil');
      return toDTO(profile, claims.email);
    },
    async update(claims: AuthClaims, input: UpdateProfileInput): Promise<ProfileDTO> {
      return toDTO(await deps.repo.update(claims.userId, input), claims.email);
    },
    /**
     * LGPD: apaga os dados (cascata a partir do perfil) e depois o usuário no Supabase Auth. `remember` guarda o id
     * para um token antigo não recriar o perfil; a limpeza da demo não precisa (os tokens dela já expiraram).
     */
    async deleteAccount(userId: string, { remember = true }: { remember?: boolean } = {}): Promise<void> {
      await deps.repo.delete(userId, remember);
      deps.provisioner.forget(userId);
      try {
        await deps.authAdmin.deleteUser(userId);
      } catch (err) {
        // A pessoa continua no Auth: sem desfazer a marca, ela ficaria com 401 para sempre (revisão final).
        if (remember) await deps.repo.forgetDeleted(userId);
        throw err;
      }
    },
    /**
     * Exclusão sem ninguém olhando (rotina diária das assinaturas, sub-projeto 24): o Auth primeiro, depois os dados.
     * Se o Auth falha, nada foi apagado e a linha `expired` da assinatura continua lá: a próxima rotina tenta de novo.
     * Se os dados falham depois do Auth, também: na volta, o Auth responde 404 (tratado como sucesso) e os dados saem.
     * Assim o login nunca fica para trás sem ninguém para encontrá-lo (LGPD, CodeRabbit PR #48). Tudo sob a trava do
     * perfil e só se `stillDue` ainda confirmar: uma conta que virou cortesia no meio não é apagada. Devolve se apagou.
     */
    async deleteAccountAuthFirstIf(userId: string, stillDue: (tx: DbClient) => Promise<boolean>): Promise<boolean> {
      const deleted = await deps.repo.deleteIf(userId, stillDue, () => deps.authAdmin.deleteUser(userId));
      if (deleted) deps.provisioner.forget(userId);
      return deleted;
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
