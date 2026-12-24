import { describe, expect, it, vi } from 'vitest';
import { AuthRefusedError, createSupabaseAuthAdmin } from './auth-admin';

const USER_ID = '0b6f2c1e-9d3a-4c1b-8e2f-123456789abc';

function authAnswering(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  return { fn, admin: createSupabaseAuthAdmin('https://exemplo.supabase.co', 'chave-de-teste', fn as unknown as typeof fetch) };
}

describe('logins no Supabase Auth (SP29)', () => {
  const raw = { id: USER_ID, is_anonymous: true, email: '', created_at: '2026-11-01T00:00:00Z' };

  it('lista a página pedida, só com o que a limpeza precisa', async () => {
    const { fn, admin } = authAnswering(200, { users: [raw] });
    expect(await admin.listUsers(12, 200)).toEqual([{ id: USER_ID, isAnonymous: true, hasEmail: false, createdAt: new Date('2026-11-01T00:00:00Z') }]);
    expect(String((fn.mock.calls[0] as unknown[])[0])).toMatch(/\/admin\/users\?page=12&per_page=200/);
  });

  it('e-mail confirmado ou só pedido (new_email) conta como conta com e-mail; sem is_anonymous não é anônimo', async () => {
    const { admin } = authAnswering(200, { users: [{ ...raw, email: 'a@b.com' }, { ...raw, new_email: 'a@b.com' }, { ...raw, is_anonymous: undefined }] });
    const users = await admin.listUsers(1, 200);
    expect(users.map((u) => u.hasEmail)).toEqual([true, true, false]);
    expect(users[2]!.isAnonymous).toBe(false);
  });

  it('listagem que falha lança; login que não existe mais é nulo', async () => {
    await expect(authAnswering(401, { message: 'Invalid API key' }).admin.listUsers(1, 200)).rejects.toThrow(/listar/);
    expect(await authAnswering(404, { code: 404, error_code: 'user_not_found', msg: 'User not found' }).admin.getUser(USER_ID)).toBeNull();
    await expect(authAnswering(500, { message: 'x' }).admin.getUser(USER_ID)).rejects.toThrow(/ler/);
  });
});

describe('e-mail da conta, para achar as assinaturas antes de excluir', () => {
  it('devolve o e-mail; login apagado ou sem e-mail é nulo; falha lança, para nada ser apagado', async () => {
    const user = { id: USER_ID, email: 'pessoa@fincontrol.dev', created_at: '2026-11-01T00:00:00Z' };
    expect(await authAnswering(200, user).admin.emailOf(USER_ID)).toBe('pessoa@fincontrol.dev');
    expect(await authAnswering(200, { ...user, email: '' }).admin.emailOf(USER_ID)).toBeNull();
    expect(await authAnswering(404, { code: 404, error_code: 'user_not_found', msg: 'User not found' }).admin.emailOf(USER_ID)).toBeNull();
    await expect(authAnswering(500, { message: 'x' }).admin.emailOf(USER_ID)).rejects.toThrow(/ler/);
  });
});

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
