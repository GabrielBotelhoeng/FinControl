import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeGateway, signedIn } from '../../test/fakes';
import { AuthProvider, useAuth } from './auth-context';
import type { AuthSession } from './gateway';
import { browserPushClient, rememberPushOwner } from '../push/push-client';

// Espiões, e não vi.mock: o test/setup.ts já carregou o auth-context, com o push-client de verdade.
let unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe');

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

const OTHER: AuthSession = { accessToken: 'tok-b', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } };
const RENEWED: AuthSession = { ...signedIn(), accessToken: 'tok-novo' };

/** Um token como o do Supabase: a renovação mantém o `session_id`, e um login novo troca. */
const session = (id: string, version: number): AuthSession => ({ ...signedIn(), accessToken: `cabecalho.${btoa(JSON.stringify({ session_id: id }))}.${version}` });

const start = async (initial: AuthSession = signedIn()) => {
  vi.spyOn(browserPushClient, 'support').mockReturnValue('supported');
  unsubscribe.mockReset().mockResolvedValue(null);
  const fake = fakeGateway(initial);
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

  it('a pessoa só aparece como deslogada depois de os avisos saírem do aparelho, e o logout só começa aí', async () => {
    const { gateway } = await start();
    let cleaned = () => {};
    unsubscribe.mockImplementationOnce(() => new Promise((resolve) => (cleaned = () => resolve(null))));
    let leaving = Promise.resolve();
    await act(async () => {
      leaving = auth.signOut();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(auth.status).toBe('signed-in');
    expect(gateway.signOut).not.toHaveBeenCalled();
    await act(async () => {
      cleaned();
      await leaving;
    });
    expect(gateway.signOut).toHaveBeenCalledTimes(1);
    expect(auth.status).toBe('signed-out');
  });

  const moments = ['durante a limpeza dos avisos', 'com o logout do provedor no ar'] as const;
  const changes = [
    ['outra conta entrou', OTHER, true],
    ['a mesma conta entrou de novo (sessão nova)', session('s2', 1), true],
    ['só o token foi renovado', session('s1', 2), false],
  ] as const;
  it.each(moments.flatMap((moment) => changes.map((change) => [moment, ...change] as const)))('%s, %s', async (moment, _name, next, stays) => {
    const { gateway, emit } = await start(session('s1', 1));
    const change = async () => emit(next);
    if (moment === moments[0]) unsubscribe.mockImplementationOnce(async () => change().then(() => null));
    else gateway.signOut.mockImplementationOnce(change);
    await act(() => auth.signOut());
    expect(auth.status).toBe(stays ? 'signed-in' : 'signed-out');
    expect(auth.currentUserId()).toBe(stays ? next.user.id : undefined);
    if (moment === moments[0]) expect(gateway.signOut).toHaveBeenCalledTimes(stays ? 0 : 1);
  });

  describe('a inscrição de avisos do navegador', () => {
    afterEach(() => Reflect.deleteProperty(navigator, 'serviceWorker'));

    /** O navegador de verdade por baixo do push-client; `whileReading` acontece enquanto ele procura a inscrição. */
    async function leave(owner: string | null, whileReading: (emit: (s: AuthSession | null) => void) => void) {
      const { emit } = await start(session('s1', 1));
      unsubscribe.mockRestore();
      if (owner) rememberPushOwner(owner);
      const cancel = vi.fn(async () => true);
      const getSubscription = async () => {
        whileReading(emit);
        return { endpoint: 'https://push/abc', unsubscribe: cancel };
      };
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription } }) } });
      await act(() => auth.signOut());
      unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe');
      return cancel;
    }

    it('já é da sessão que acabou de entrar: não é cancelada', async () => {
      const cancel = await leave('s1', (emit) => {
        emit(session('s2', 1));
        rememberPushOwner('s2');
      });
      expect(cancel).not.toHaveBeenCalled();
      expect(auth.status).toBe('signed-in');
    });

    it('outra sessão entrou, mas a inscrição ainda é da que sai: é cancelada', async () => {
      const cancel = await leave('s1', (emit) => emit(session('s2', 1)));
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it.each([['desta sessão', 's1'], ['de uma sessão antiga', 's0'], ['de dono desconhecido (antes desta versão)', null]])('%s: é cancelada ao sair', async (_name, owner) => {
      const cancel = await leave(owner, () => {});
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(auth.status).toBe('signed-out');
    });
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
