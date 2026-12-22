import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeGateway, signedIn } from '../../test/fakes';
import { AuthProvider, useAuth } from './auth-context';
import type { AuthSession } from './gateway';
import { browserPushClient } from '../push/push-client';

// Espiões, e não vi.mock: o test/setup.ts já carregou o auth-context, com o push-client de verdade.
const unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe');

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

const OTHER: AuthSession = { accessToken: 'tok-b', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } };
const RENEWED: AuthSession = { ...signedIn(), accessToken: 'tok-novo' };

const start = async () => {
  vi.spyOn(browserPushClient, 'support').mockReturnValue('supported');
  unsubscribe.mockReset().mockResolvedValue(null);
  const fake = fakeGateway(signedIn());
  render(<AuthProvider gateway={fake.gateway}><Probe /></AuthProvider>);
  await waitFor(() => expect(auth.status).toBe('signed-in'));
  return fake;
};

describe('AuthProvider: a sessão muda durante a saída (CodeRabbit, PR #53)', () => {
  /** A sessão muda entre o 401 e a conferência da saída. */
  async function refusedThen(next: AuthSession) {
    const { gateway, emit } = await start();
    gateway.getSession.mockImplementationOnce(async () => {
      emit(next);
      return next;
    });
    await act(() => auth.signOut('tok'));
    return gateway;
  }

  it('401, e o token foi renovado: a sessão continua, e os avisos deste aparelho nem são tocados', async () => {
    const gateway = await refusedThen(RENEWED);
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.status).toBe('signed-in');
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('401, e outra conta entrou: ela fica, com a conversa dela, e os avisos da anterior saem do aparelho', async () => {
    sessionStorage.setItem('fincontrol:assistente:u9', '[]');
    const gateway = await refusedThen(OTHER);
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.user?.id).toBe('u9');
    expect(sessionStorage.getItem('fincontrol:assistente:u9')).toBe('[]');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    sessionStorage.clear();
  });

  it('401, e a sessão não pôde ser lida: ninguém sai e os avisos ficam', async () => {
    const { gateway } = await start();
    gateway.getSession.mockRejectedValueOnce(new Error('sem acesso'));
    await act(() => auth.signOut('tok'));
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.status).toBe('signed-in');
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('401 com a mesma sessão: sai e limpa os avisos', async () => {
    const gateway = await refusedThen(signedIn());
    expect(gateway.signOut).toHaveBeenCalledTimes(1);
    expect(auth.status).toBe('signed-out');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([['outra conta entrou: ela fica', OTHER, 'signed-in'], ['só o token foi renovado: sai', RENEWED, 'signed-out']])(
    'com o logout do provedor no ar, %s', async (_name, next, status) => {
      const { gateway, emit } = await start();
      let finish = () => {};
      gateway.signOut.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
      await act(async () => {
        const leaving = auth.signOut();
        // A limpeza dos avisos não espera o provedor.
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        emit(next);
        finish();
        await leaving;
      });
      expect(auth.status).toBe(status);
      expect(auth.user?.id).toBe(status === 'signed-in' ? 'u9' : undefined);
      expect(auth.currentUserId()).toBe(status === 'signed-in' ? 'u9' : undefined);
    },
  );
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
