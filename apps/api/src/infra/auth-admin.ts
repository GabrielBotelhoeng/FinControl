import { createClient } from '@supabase/supabase-js';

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
      if (error && error.status !== 404) throw new Error(`Falha ao excluir usuário no Auth: ${error.message}`);
    },
  };
}
