import { describe, expect, it, vi } from 'vitest';
import { AuthRefusedError, createSupabaseAuthAdmin } from './auth-admin';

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

  it('chave inválida (401) é recusa clara: nada foi apagado lá', async () => {
    const { admin } = authAnswering(401, { message: 'Invalid API key' });
    await expect(admin.deleteUser(USER_ID)).rejects.toBeInstanceOf(AuthRefusedError);
  });

  it('5xx é resultado desconhecido (pode ter apagado): não é recusa clara (CodeRabbit PR #49, 4ª rodada)', async () => {
    const { admin } = authAnswering(503, { message: 'upstream timeout' });
    const err = await admin.deleteUser(USER_ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AuthRefusedError);
  });

  it('falha de rede é resultado desconhecido', async () => {
    const fn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const admin = createSupabaseAuthAdmin('https://exemplo.supabase.co', 'chave-de-teste', fn as unknown as typeof fetch);
    const err = await admin.deleteUser(USER_ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AuthRefusedError);
  });
});
