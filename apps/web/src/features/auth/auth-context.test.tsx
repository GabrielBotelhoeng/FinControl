import { act, cleanup, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeGateway, signedIn } from '../../test/fakes';
import { AuthProvider, useAuth } from './auth-context';
import type { AuthSession } from './gateway';

const push = vi.hoisted(() => ({ forget: async () => {} }));
vi.mock('../push/push-client', () => ({ forgetThisDevice: () => push.forget() }));

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

const OTHER: AuthSession = { accessToken: 'tok-b', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } };
const RENEWED: AuthSession = { ...signedIn(), accessToken: 'tok-novo' };

/** A sessão muda enquanto a saída ainda limpa os avisos deste aparelho. */
async function changeWhileLeaving(refusedToken: string | undefined, next: AuthSession) {
  let release = () => {};
  push.forget = () => new Promise<void>((resolve) => (release = resolve));
  const { gateway, emit } = fakeGateway(signedIn());
  render(<AuthProvider gateway={gateway}><Probe /></AuthProvider>);
  await waitFor(() => expect(auth.status).toBe('signed-in'));
  await act(async () => {
    const leaving = auth.signOut(refusedToken);
    emit(next);
    release();
    await leaving;
  });
  push.forget = async () => {};
  return gateway;
}

describe('AuthProvider: a sessão muda durante a saída (CodeRabbit, PR #53)', () => {
  it.each([['por um 401', 'tok'], ['pelo botão', undefined]])('outra conta entrou: a saída %s não a derruba', async (_name, refused) => {
    sessionStorage.setItem('fincontrol:assistente:u9', '[]');
    const gateway = await changeWhileLeaving(refused, OTHER);
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.user?.id).toBe('u9');
    expect(sessionStorage.getItem('fincontrol:assistente:u9')).toBe('[]');
    sessionStorage.clear();
  });

  it('token renovado: o 401 do token antigo não encerra a sessão, mas o botão de sair sim', async () => {
    const refused = await changeWhileLeaving('tok', RENEWED);
    expect(refused.signOut).not.toHaveBeenCalled();
    expect(auth.status).toBe('signed-in');
    cleanup();
    const clicked = await changeWhileLeaving(undefined, RENEWED);
    expect(clicked.signOut).toHaveBeenCalledTimes(1);
    expect(auth.status).toBe('signed-out');
  });

  it('401 com a mesma sessão: sai', async () => {
    const gateway = await changeWhileLeaving('tok', signedIn());
    expect(gateway.signOut).toHaveBeenCalledTimes(1);
    expect(auth.status).toBe('signed-out');
  });
});

describe('AuthProvider', () => {
  it('sai mesmo quando o provedor falha no logout (token expirado)', async () => {
    const { gateway } = fakeGateway(signedIn());
    gateway.signOut.mockRejectedValueOnce(new Error('Invalid JWT'));
    render(<AuthProvider gateway={gateway}><Probe /></AuthProvider>);
    await waitFor(() => expect(auth.status).toBe('signed-in'));
    await act(async () => {
      await auth.signOut();
    });
    expect(auth.status).toBe('signed-out');
  });

  it('sair apaga a conversa do assistente da aba (A6)', async () => {
    sessionStorage.setItem('fincontrol:assistente:u1', '[]');
    sessionStorage.setItem('outra-coisa', 'fica');
    const { gateway } = fakeGateway(signedIn());
    render(<AuthProvider gateway={gateway}><Probe /></AuthProvider>);
    await waitFor(() => expect(auth.status).toBe('signed-in'));
    await act(async () => {
      await auth.signOut();
    });
    expect(sessionStorage.getItem('fincontrol:assistente:u1')).toBeNull();
    expect(sessionStorage.getItem('outra-coisa')).toBe('fica');
    sessionStorage.clear();
  });
});
