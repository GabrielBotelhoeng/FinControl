import type { SupabaseClient, User } from '@supabase/supabase-js';

/**
 * O Auth recusou com clareza, antes de apagar (400, 401 como "Invalid API key", 403): o login continua lá. Qualquer
 * outra falha (timeout, rede, 5xx) é resultado desconhecido: pode ter apagado (CodeRabbit PR #49, 4ª rodada).
 */
export class AuthRefusedError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'AuthRefusedError';
  }
}

const CLEAR_REFUSALS = new Set([400, 401, 403]);

/** O que a limpeza de anônimos precisa saber de um login, sem o e-mail em si (SP29). */
export type AuthUser = { id: string; isAnonymous: boolean; hasEmail: boolean; createdAt: Date };

export interface AuthAdmin {
  deleteUser(userId: string): Promise<void>;
  /** Uma página (a partir de 1) dos logins do Auth; vazia quando acabou. */
  listUsers(page: number, perPage: number): Promise<AuthUser[]>;
  /** Nulo se o login não existe mais (404). */
  getUser(userId: string): Promise<AuthUser | null>;
  /** O e-mail da conta, só para achar as assinaturas dela no Mercado Pago antes de excluir; nunca vai para o log. Nulo sem login ou sem e-mail. */
  emailOf(userId: string): Promise<string | null>;
}

const toAuthUser = (u: User): AuthUser => ({
  id: u.id,
  isAnonymous: u.is_anonymous === true,
  // `new_email`: visitante que pediu para virar conta e ainda não confirmou; já é uma pessoa com e-mail.
  hasEmail: Boolean(u.email || u.new_email),
  createdAt: new Date(u.created_at),
});

/** `fetchFn` só nos testes: o 404 (usuário já apagado) é sucesso, qualquer outra falha lança. */
export function createSupabaseAuthAdmin(supabaseUrl: string, serviceRoleKey: string, fetchFn?: typeof fetch): AuthAdmin {
  // Só excluir conta e a limpeza diária usam: carrega no primeiro uso, para não atrasar a partida da função (E-014).
  let client: SupabaseClient | undefined;
  const authClient = async () => {
    const { createClient } = await import('@supabase/supabase-js');
    client ??= createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      ...(fetchFn ? { global: { fetch: fetchFn } } : {}),
    });
    return client.auth.admin;
  };
  return {
    async deleteUser(userId) {
      const { error } = await (await authClient()).deleteUser(userId);
      if (!error || error.status === 404) return;
      const message = `Falha ao excluir usuário no Auth: ${error.message}`;
      if (error.status !== undefined && CLEAR_REFUSALS.has(error.status)) throw new AuthRefusedError(error.status, message);
      throw new Error(message);
    },
    async listUsers(page, perPage) {
      const { data, error } = await (await authClient()).listUsers({ page, perPage });
      if (error) throw new Error(`Falha ao listar usuários no Auth: ${error.message}`);
      return data.users.map(toAuthUser);
    },
    async getUser(userId) {
      const { data, error } = await (await authClient()).getUserById(userId);
      if (error?.status === 404) return null;
      if (error || !data.user) throw new Error(`Falha ao ler usuário no Auth: ${error?.message ?? 'sem usuário'}`);
      return toAuthUser(data.user);
    },
    async emailOf(userId) {
      const { data, error } = await (await authClient()).getUserById(userId);
      if (error?.status === 404) return null;
      if (error || !data.user) throw new Error(`Falha ao ler usuário no Auth: ${error?.message ?? 'sem usuário'}`);
      return data.user.email || null;
    },
  };
}
