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

export function createProfileService(deps: {
  repo: ProfileRepository;
  provisioner: Provisioner;
  authAdmin: AuthAdmin;
  /** Sub-projeto 25: cancela a assinatura no Mercado Pago antes de apagar (lança se não conseguir). */
  beforeDelete?: (userId: string) => Promise<void>;
}) {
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
      await deps.beforeDelete?.(userId);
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
     * Exclusão sem ninguém olhando (rotina diária das assinaturas, sub-projeto 24), em três passos (CodeRabbit PR #48):
     * A) sob a trava do perfil, confere `stillDue` e lembra o id num commit próprio: daí em diante nenhuma requisição
     *    da conta passa (401) e ela não vira cortesia; B) o Auth (404 = sucesso); C) os dados. Se B ou C falham, a
     *    assinatura continua `expired` e a próxima rotina retoma do A, que é idempotente. Devolve se apagou.
     */
    async deleteAccountAuthFirstIf(userId: string, stillDue: (tx: DbClient) => Promise<boolean>): Promise<boolean> {
      if (!(await deps.repo.markDeletedIf(userId, stillDue))) return false;
      // Depois da marca (a conta já não volta) e antes do Auth: se falhar, a rotina tenta de novo no dia seguinte.
      await deps.beforeDelete?.(userId);
      await deps.authAdmin.deleteUser(userId);
      await deps.repo.delete(userId);
      deps.provisioner.forget(userId);
      return true;
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
