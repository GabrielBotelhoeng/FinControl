import { notificationPrefs, type ProfileDTO, type ThemePreference, type UpdateProfileInput } from '@fincontrol/shared';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../../http/errors';
import { AuthRefusedError, type AuthAdmin } from '../../infra/auth-admin';
import type { Logger } from '../../infra/logger';
import type { DbClient } from '../../infra/prisma';
import type { AuthClaims } from '../../infra/token-verifier';
import type { ProfileRepository } from './profile.repository';
import type { Provisioner } from './provisioning';

/** A rotina roda a cada 12 h (com até 1 h de atraso): quem falhou é tentado na rodada seguinte, depois das outras. */
const RETRY_AFTER_MINUTES = 8 * 60;

/** Resposta do DELETE /me quando a exclusão ficou para a rotina terminar (202). */
export const PENDING_DELETION = 'Recebemos o seu pedido. A exclusão da conta está em andamento e será concluída automaticamente.';

type ProfileRecord = { id: string; name: string; isDemo: boolean; theme: ThemePreference; notificationPrefs: unknown };

const toDTO = (p: ProfileRecord, email: string | null): ProfileDTO => ({
  id: p.id, name: p.name, email, isDemo: p.isDemo, theme: p.theme, notificationPrefs: notificationPrefs(p.notificationPrefs),
});

export function createProfileService(deps: {
  repo: ProfileRepository;
  provisioner: Provisioner;
  authAdmin: Pick<AuthAdmin, 'deleteUser'>;
  /** Sub-projeto 25: cancela as assinaturas no Mercado Pago antes de apagar (`ServiceUnavailableError` se não conseguir). Devolve se conferiu tudo lá. */
  beforeDelete?: (userId: string) => Promise<boolean>;
  /** Chamado logo depois de o login sair, só se `beforeDelete` conferiu tudo: se os dados falharem, a próxima tentativa sabe que só eles faltam. */
  loginDeleted?: (userId: string) => Promise<void>;
  logger?: Pick<Logger, 'error'>;
}) {
  /** Melhor esforço: sem a anotação, a rotina só confere o Mercado Pago de novo. */
  const noteLoginDeleted = async (userId: string): Promise<void> => {
    try {
      await deps.loginDeleted?.(userId);
    } catch (err) {
      deps.logger?.error({ userId, err: err instanceof Error ? err.message : String(err) }, 'falha ao anotar que o login já saiu');
    }
  };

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
     * LGPD, em quatro passos (E-010 e CodeRabbit PR #49): A) admissão: sob a trava do perfil, a conta é lembrada em
     * `deleted_users` num commit próprio; daí em diante nenhuma requisição dela passa (401) e nenhuma assinatura ou Pix
     * nasce (a trava da conta lê a marca). B) cancela no Mercado Pago o que foi assinado antes da admissão. C) apaga o
     * login no Supabase Auth (404 = já apagado). D) apaga os dados. Se C é recusado, a admissão é desfeita, nada é
     * apagado e a pessoa recebe 503 para tentar de novo. Se B não consegue (Mercado Pago fora do ar; o direito de excluir
     * não depende dele) ou D falha, a marca fica, a conta segue bloqueada e a rotina diária termina a exclusão
     * (`pendingDeletions`), seja qual for o status da conta, inclusive cortesia.
     */
    async deleteAccount(userId: string, { remember = true }: { remember?: boolean } = {}): Promise<'deleted' | 'pending'> {
      const claim = await deps.repo.claimDeletion(userId, async () => true);
      if (!claim) throw new ConflictError('A exclusão da sua conta já está em andamento. Aguarde alguns minutos.');
      const { claimId } = claim;
      // Falhou antes dos dados: uma marca nova é desfeita (a pessoa volta); uma herdada de uma exclusão anterior, que
      // pode já ter apagado o Auth, fica para a rotina terminar, e só a posse é solta (CodeRabbit PR #49, 3ª rodada).
      const giveBack = () => (claim.fresh ? deps.repo.releaseClaim(userId, claimId) : deps.repo.dropClaim(userId, claimId, 0));
      let checked: boolean | undefined;
      try {
        checked = await deps.beforeDelete?.(userId);
      } catch (err) {
        if (!(err instanceof ServiceUnavailableError)) {
          await giveBack();
          throw err;
        }
        // A causa já está no log. Nada foi apagado ainda: a rotina recomeça daqui, cancela e só então apaga.
        deps.logger?.error({ userId }, 'exclusão da conta pendente: a rotina diária cancela as assinaturas e termina');
        await deps.repo.dropClaim(userId, claimId, 0).catch((dropErr: unknown) =>
          deps.logger?.error({ userId, err: dropErr instanceof Error ? dropErr.message : String(dropErr) }, 'falha ao soltar a posse da exclusão'),
        );
        return 'pending';
      }
      try {
        await deps.authAdmin.deleteUser(userId);
      } catch (err) {
        // Só uma recusa clara do Auth garante que o login ficou: aí a marca nova é desfeita. Timeout, rede ou 5xx podem
        // ter apagado o login; a marca fica, sem dono, e a rotina retoma (404 do Auth = já apagado; CodeRabbit PR #49).
        deps.logger?.error({ userId, err: err instanceof Error ? err.message : String(err) }, 'exclusão da conta parada: falha no Supabase Auth');
        if (err instanceof AuthRefusedError) {
          await giveBack();
          throw new ServiceUnavailableError('Não foi possível excluir a conta agora e nada foi apagado. Tente de novo em alguns minutos.');
        }
        // Resultado desconhecido: o pedido foi aceito e a rotina termina; a pessoa não pode ouvir "nada foi apagado"
        // (CodeRabbit PR #49, 5ª rodada). A rota responde 202 com `PENDING_DELETION`. Soltar a posse é melhor esforço:
        // se falhar, a marca fica e a posse vence em minutos, e a rotina retoma do mesmo jeito (6ª rodada).
        await deps.repo.dropClaim(userId, claimId, 0).catch((dropErr: unknown) =>
          deps.logger?.error({ userId, err: dropErr instanceof Error ? dropErr.message : String(dropErr) }, 'falha ao soltar a posse da exclusão'),
        );
        return 'pending';
      }
      if (checked) await noteLoginDeleted(userId);
      try {
        await deps.repo.delete(userId, remember);
      } catch (err) {
        // Passou do Auth: a marca fica e a rotina diária termina, já na próxima rodada (sem espera). Para a pessoa, o
        // pedido está aceito e em andamento (202), não um erro (CodeRabbit PR #49).
        deps.logger?.error({ userId, err: err instanceof Error ? err.message : String(err) }, 'exclusão da conta parada nos dados depois do Auth');
        await deps.repo.dropClaim(userId, claimId, 0).catch((dropErr: unknown) =>
          deps.logger?.error({ userId, err: dropErr instanceof Error ? dropErr.message : String(dropErr) }, 'falha ao soltar a posse da exclusão'),
        );
        return 'pending';
      }
      deps.provisioner.forget(userId);
      return 'deleted';
    },
    /**
     * Exclusão sem ninguém olhando (rotina diária das assinaturas, sub-projeto 24), em três passos (CodeRabbit PR #48):
     * A) sob a trava do perfil, confere `stillDue`, lembra o id e toma a posse num commit próprio (sem posse, pula): daí em diante nenhuma requisição
     *    da conta passa (401) e ela não vira cortesia; B) o Auth (404 = sucesso); C) os dados. Se B ou C falham, a
     *    assinatura continua `expired` e a próxima rotina retoma do A, que é idempotente. Devolve se apagou.
     */
    async deleteAccountAuthFirstIf(userId: string, stillDue: (tx: DbClient) => Promise<boolean>): Promise<boolean> {
      const claimId = (await deps.repo.claimDeletion(userId, stillDue))?.claimId;
      if (!claimId) return false;
      try {
        // Depois da marca (a conta já não volta) e antes do Auth: se falhar, a rotina tenta de novo no dia seguinte.
        const checked = await deps.beforeDelete?.(userId);
        await deps.authAdmin.deleteUser(userId);
        if (checked) await noteLoginDeleted(userId);
        await deps.repo.delete(userId);
      } catch (err) {
        // A marca fica; a posse sai, e a conta vai para o fim da fila das pendentes (CodeRabbit PR #49).
        await deps.repo.dropClaim(userId, claimId, RETRY_AFTER_MINUTES).catch(() => undefined);
        throw err;
      }
      deps.provisioner.forget(userId);
      return true;
    },
    /**
     * Login do Auth que ficou sem perfil (limpeza de anônimos, SP29; CodeRabbit PR #52). Sob a trava do perfil, confere
     * que ele continua sem perfil e marca a exclusão ANTES do Auth: quem volta no meio recebe 401 em vez de criar um
     * perfil órfão. Se já há perfil, devolve falso e o login fica. Se o Auth falha, a marca nova sai, ao contrário da
     * rotina das assinaturas: sem perfil não há exclusão a terminar, e um visitante que depois virasse conta com e-mail
     * ficaria bloqueado para sempre.
     */
    async deleteLoginWithoutProfile(userId: string): Promise<boolean> {
      const claim = await deps.repo.claimDeletion(userId, async (tx) => (await tx.profile.count({ where: { id: userId } })) === 0);
      if (!claim) return false;
      try {
        await deps.authAdmin.deleteUser(userId);
      } catch (err) {
        await (claim.fresh ? deps.repo.releaseClaim(userId, claim.claimId) : deps.repo.dropClaim(userId, claim.claimId, 0));
        throw err;
      }
      deps.provisioner.forget(userId);
      return true;
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
