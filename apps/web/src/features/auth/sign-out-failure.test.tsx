import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './auth-context';
import { authStorageKey, createAuthClient } from './client';
import { createSupabaseGateway } from './gateway';

const URL_AUTH = 'https://projeto.supabase.co';
const KEY = authStorageKey(URL_AUTH);

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

/** Uma sessão como o Supabase guarda no navegador. */
function stored(userId: string, sessionId: string, expiresIn = 3_600) {
  const token = `cabecalho.${btoa(JSON.stringify({ sub: userId, session_id: sessionId }))}.assinatura`;
  const user = { id: userId, email: `${userId}@exemplo.com`, is_anonymous: false, app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '2026-01-01T00:00:00Z' };
  return JSON.stringify({ access_token: token, refresh_token: `renova-${sessionId}`, token_type: 'bearer', expires_in: expiresIn, expires_at: Math.floor(Date.now() / 1000) + expiresIn, user });
}

/** Abre a página com o auth-js de verdade; só a rede é falsa. */
async function open() {
  cleanup();
  render(
    <AuthProvider gateway={createSupabaseGateway(createAuthClient(URL_AUTH, 'anon'), KEY)}>
      <Probe />
    </AuthProvider>,
  );
  await waitFor(() => expect(auth.status).not.toBe('loading'));
}

describe('sair com o logout do Supabase falhando (revisão do PR #64)', () => {
  const fetchFn = vi.fn<typeof fetch>();
  const scopes = () => fetchFn.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('scope')).filter(Boolean);
  beforeEach(() => {
    fetchFn.mockReset();
    vi.stubGlobal('fetch', fetchFn);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ['sem rede', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['erro 500', async () => new Response('{}', { status: 500 })],
    ['erro 503', async () => new Response('{}', { status: 503 })],
  ])('%s: a sessão sai do aparelho, e recarregar não traz a conta de volta', async (_name, answer) => {
    localStorage.setItem(KEY, stored('ana', 's1'));
    await open();
    expect(auth.user?.id).toBe('ana');
    fetchFn.mockImplementation(answer);
    await act(() => auth.signOut());
    expect(auth.status).toBe('signed-out');
    expect(localStorage.getItem(KEY)).toBeNull();
    await open();
    expect(auth.status).toBe('signed-out');
    expect(scopes()).toEqual(['global', 'local']);
  });

  it('o logout funciona: um pedido só, que encerra a conta em todos os aparelhos', async () => {
    localStorage.setItem(KEY, stored('ana', 's1'));
    await open();
    fetchFn.mockImplementation(async () => new Response(null, { status: 204 }));
    await act(() => auth.signOut());
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(scopes()).toEqual(['global']);
  });

  it.each([
    ['outra conta entrou', 'bia', 's2'],
    ['a mesma conta entrou de novo', 'ana', 's2'],
  ])('%s em outra aba enquanto o logout falhava: a sessão nova fica guardada', async (_name, userId, sessionId) => {
    localStorage.setItem(KEY, stored('ana', 's1'));
    await open();
    const next = stored(userId, sessionId);
    fetchFn.mockImplementation(async () => {
      localStorage.setItem(KEY, next);
      throw new TypeError('Failed to fetch');
    });
    await act(() => auth.signOut());
    expect(localStorage.getItem(KEY)).toBe(next);
    expect(scopes()).toEqual(['global']);
  });

  it('o token venceu e não há rede para renovar: a sessão sai do aparelho do mesmo jeito', async () => {
    localStorage.setItem(KEY, stored('ana', 's1'));
    await open();
    localStorage.setItem(KEY, stored('ana', 's1', -60));
    fetchFn.mockRejectedValue(new TypeError('Failed to fetch'));
    vi.useFakeTimers();
    try {
      let leaving = Promise.resolve();
      act(() => void (leaving = auth.signOut()));
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      await act(() => leaving);
    } finally {
      vi.useRealTimers();
    }
    expect(auth.status).toBe('signed-out');
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
