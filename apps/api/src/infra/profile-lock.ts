import type { DbClient } from './prisma';

/**
 * Trava por usuário, até o fim da transação, compartilhada pela criação e pela exclusão do perfil e pelas mudanças de
 * assinatura que disputam com a rotina diária (sub-projeto 24). Fica fora dos módulos para não criar import circular.
 */
export async function lockProfile(tx: DbClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('profile'), hashtext(${userId}))`;
}
