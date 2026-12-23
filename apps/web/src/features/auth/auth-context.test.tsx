import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeApi, fakeGateway, signedIn } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { AuthProvider, useAuth } from './auth-context';
import type { AuthSession } from './gateway';
import { browserPushClient, type PushClient } from '../push/push-client';
import { PushSettings } from '../push/push-settings';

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
  async function refusedThen(next: AuthSession, opened = () => {}) {
    const { gateway, emit } = await start();
    opened();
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
    const gateway = await refusedThen(OTHER, () => sessionStorage.setItem('fincontrol:assistente:u9', '[]'));
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.user?.id).toBe('u9');
    expect(sessionStorage.getItem('fincontrol:assistente:u9')).toBe('[]');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    sessionStorage.clear();
  });

  it('401, e a leitura da sessão chega atrasada, com uma conta que já não é a de agora: nada da atual é limpo', async () => {
    const { gateway, emit } = await start();
    const now: AuthSession = { accessToken: 'tok-c', user: { id: 'u5', email: 'caio@exemplo.com', isAnonymous: false } };
    gateway.getSession.mockImplementationOnce(async () => {
      emit(now);
      sessionStorage.setItem('fincontrol:assistente:u5', '[]');
      return OTHER;
    });
    await act(() => auth.signOut('tok'));
    expect(auth.user?.id).toBe('u5');
    expect(sessionStorage.getItem('fincontrol:assistente:u5')).toBe('[]');
    // Só a limpeza da troca da primeira conta para a atual.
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

  it.each([
    ['o token foi renovado', async () => RENEWED],
    ['a sessão não pôde ser lida', async () => Promise.reject(new Error('sem acesso'))],
  ])('401, e durante a limpeza dos avisos %s: a saída é cancelada, e a sessão fica com a conversa dela', async (_name, read) => {
    sessionStorage.setItem('fincontrol:assistente:u1', '[]');
    const { gateway } = await start();
    unsubscribe.mockImplementationOnce(async () => {
      gateway.getSession.mockImplementation(read);
      return null;
    });
    await act(() => auth.signOut('tok'));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(auth.status).toBe('signed-in');
    expect(sessionStorage.getItem('fincontrol:assistente:u1')).toBe('[]');
    sessionStorage.clear();
  });

  it('outra aba já encerrou a sessão, e a pessoa pede para sair nesta: a conversa e os avisos são limpos mesmo assim (CodeRabbit, PR #53)', async () => {
    const { gateway, emit } = await start();
    act(() => emit(null));
    sessionStorage.setItem('fincontrol:assistente:u1', '[]');
    await act(() => auth.signOut());
    expect(sessionStorage.getItem('fincontrol:assistente:u1')).toBeNull();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(gateway.signOut).not.toHaveBeenCalled();
  });

  it.each([
    ['durante a limpeza dos avisos', null, []],
    ['com o logout do provedor no ar', null, []],
    ['durante a limpeza dos avisos, e outra conta entrou', OTHER, ['fincontrol:assistente:u9']],
  ])('uma resposta atrasada do assistente grava a conversa de novo %s: ela sai do mesmo jeito', async (moment, next, left) => {
    const { gateway, emit } = await start();
    const late = async () => {
      if (next) {
        emit(next);
        sessionStorage.setItem('fincontrol:assistente:u9', '[]');
      }
      sessionStorage.setItem('fincontrol:assistente:u1', '[]');
    };
    if (moment.startsWith('com o logout')) gateway.signOut.mockImplementationOnce(late);
    else unsubscribe.mockImplementationOnce(async () => late().then(() => null));
    await act(() => auth.signOut());
    expect(Object.keys(sessionStorage)).toEqual(left);
    sessionStorage.clear();
  });

  it('401 atrasado, já sem sessão: nada é limpo', async () => {
    const { emit } = await start();
    act(() => emit(null));
    await act(() => auth.signOut('tok'));
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('outra sessão entrou durante a saída e não conseguiu gravar a inscrição no servidor: ela é cancelada mesmo assim (CodeRabbit, PR #53)', async () => {
    vi.spyOn(browserPushClient, 'support').mockReturnValue('supported');
    unsubscribe.mockRestore();
    const cancel = vi.fn(async () => true);
    let found = () => {};
    const searching = new Promise<void>((resolve) => (found = resolve));
    const getSubscription = async () => {
      await searching;
      return { endpoint: 'https://push/abc', unsubscribe: cancel };
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription } }) } });
    const client: PushClient = {
      support: () => 'supported',
      permission: () => 'granted',
      current: async () => ({ endpoint: 'https://push/abc', keys: { p256dh: 'p', auth: 'a' } }),
      subscribe: vi.fn(),
      endpoint: vi.fn(),
      unsubscribe: vi.fn(),
    };
    // A sessão nova abre a tela dos avisos, que tenta passar a inscrição para ela.
    function App() {
      auth = useAuth();
      return auth.user?.id === 'u9' ? <PushSettings isDemo={false} client={client} /> : null;
    }
    const { gateway, emit } = fakeGateway(session('s1', 1));
    const api = fakeApi({ 'GET /push/config': { enabled: true, publicKey: 'BKey' }, 'POST /push/subscriptions': () => new Error('rede') });
    try {
      renderApp(<App />, { gateway, api });
      await waitFor(() => expect(auth.status).toBe('signed-in'));
      let leaving = Promise.resolve();
      act(() => void (leaving = auth.signOut()));
      act(() => emit(OTHER));
      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/push/subscriptions', expect.anything()));
      await act(async () => {
        found();
        await leaving;
      });
      // A saída e a troca de conta cancelam, cada uma por si.
      expect(cancel).toHaveBeenCalled();
      expect(auth.user?.id).toBe('u9');
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
      unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe');
    }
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
