import { describe, expect, it, vi } from 'vitest';
import { createSupabaseAuthAdmin } from './auth-admin';

const USER_ID = '0b6f2c1e-9d3a-4c1b-8e2f-123456789abc';

function authAnswering(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  return { fn, admin: createSupabaseAuthAdmin('https://exemplo.supabase.co', 'chave-de-teste', fn as unknown as typeof fetch) };
}

describe('exclusão no Supabase Auth (E-010)', () => {
  it('apaga o usuário', async () => {
    const { fn, admin } = authAnswering(200, {});
    await expect(admin.deleteUser(USER_ID)).resolves.toBeUndefined();
    expect(String((fn.mock.calls[0] as unknown[])[0])).toContain(`/auth/v1/admin/users/${USER_ID}`);
  });

  it('404 (já apagado) conta como sucesso', async () => {
    const { admin } = authAnswering(404, { code: 404, error_code: 'user_not_found', msg: 'User not found' });
    await expect(admin.deleteUser(USER_ID)).resolves.toBeUndefined();
  });

  it('chave inválida lança, para nada ser apagado', async () => {
    const { admin } = authAnswering(401, { message: 'Invalid API key' });
    await expect(admin.deleteUser(USER_ID)).rejects.toThrow(/Falha ao excluir usuário no Auth/);
  });
});
