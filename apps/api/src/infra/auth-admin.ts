import { createClient } from '@supabase/supabase-js';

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

export interface AuthAdmin {
  deleteUser(userId: string): Promise<void>;
}

/** `fetchFn` só nos testes: o 404 (usuário já apagado) é sucesso, qualquer outra falha lança. */
export function createSupabaseAuthAdmin(supabaseUrl: string, serviceRoleKey: string, fetchFn?: typeof fetch): AuthAdmin {
  const client = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetchFn ? { global: { fetch: fetchFn } } : {}),
  });
  return {
    async deleteUser(userId) {
      const { error } = await client.auth.admin.deleteUser(userId);
      if (!error || error.status === 404) return;
      const message = `Falha ao excluir usuário no Auth: ${error.message}`;
      if (error.status !== undefined && CLEAR_REFUSALS.has(error.status)) throw new AuthRefusedError(error.status, message);
      throw new Error(message);
    },
  };
}
