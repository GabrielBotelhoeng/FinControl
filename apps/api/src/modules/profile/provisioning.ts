import type { Db } from '../../infra/prisma';
import { UnauthorizedError } from '../../http/errors';
import { isUniqueViolation } from '../../infra/prisma-errors';
import type { AuthClaims } from '../../infra/token-verifier';
import { lockProfile } from '../../infra/profile-lock';
import { DEFAULT_CATEGORIES } from './default-categories';
import { createInitialSubscription } from '../subscriptions/subscriptions.repository';

export type Provisioner = { ensure(claims: AuthClaims): Promise<void>; forget(userId: string): void };

function displayName(claims: AuthClaims): string {
  if (claims.name) return claims.name;
  if (claims.email) return claims.email.split('@')[0] ?? 'Visitante';
  return 'Visitante';
}

export { lockProfile };

/** Cria o perfil, as categorias padrão e a assinatura (sub-projeto 24) no primeiro acesso. Idempotente e seguro com requisições concorrentes. */
export function createProvisioner(db: Db, opts: { clock: () => Date; courtesyEmails: readonly string[]; enforced: boolean }): Provisioner {
  const known = new Set<string>();
  return {
    async ensure(claims) {
      // Toda requisição autenticada, com ou sem cache, em qualquer status e com a chave ligada ou não: conta lembrada
      // como excluída (admissão da exclusão, ou Auth apagado e dados pendentes) não passa (CodeRabbit PR #49).
      if (await db.deletedUser.findUnique({ where: { id: claims.userId }, select: { id: true } })) throw new UnauthorizedError();
      if (known.has(claims.userId)) return;
      const existing = await db.profile.findUnique({ where: { id: claims.userId }, select: { id: true } });
      if (!existing) {
        try {
          await db.$transaction(async (tx) => {
            // Mesma trava da exclusão (profile.repository): criar e excluir o mesmo usuário nunca se cruzam (CodeRabbit).
            await lockProfile(tx, claims.userId);
            // Auditoria final (LGPD): conta excluída não volta a existir com o token que ainda não expirou.
            if (await tx.deletedUser.findUnique({ where: { id: claims.userId }, select: { id: true } })) throw new UnauthorizedError();
            if (await tx.profile.findUnique({ where: { id: claims.userId }, select: { id: true } })) return;
            await tx.profile.create({ data: { id: claims.userId, name: displayName(claims), isDemo: claims.isAnonymous } });
            await tx.category.createMany({ data: DEFAULT_CATEGORIES.map((c) => ({ ...c, userId: claims.userId })) });
            await createInitialSubscription(tx, claims, { now: opts.clock(), courtesyEmails: opts.courtesyEmails, enforced: opts.enforced });
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
      known.add(claims.userId);
    },
    forget(userId) {
      known.delete(userId);
    },
  };
}
