import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../features/auth/auth-context';
import type { AuthSession } from '../features/auth/gateway';
import { browserPushClient } from '../features/push/push-client';
import type { ApiClient } from '../lib/api-client';
import { useApi } from '../lib/api-context';
import { fakeGateway, signedIn } from '../test/fakes';
import { AppProviders, ClearCacheOnUserChange } from './providers';

describe('ClearCacheOnUserChange', () => {
  it('limpa o cache quando a pessoa sai ou quando entra outra conta, para nada de um usuário aparecer para o próximo', async () => {
    const queryClient = new QueryClient();
    const { gateway, emit } = fakeGateway(signedIn());
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider gateway={gateway}>
          <ClearCacheOnUserChange queryClient={queryClient} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(gateway.getSession).toHaveBeenCalled());

    // Mesma pessoa (renovação de token): o cache fica.
    queryClient.setQueryData(['loans'], [{ id: 'l1' }]);
    act(() => emit({ ...signedIn(), accessToken: 'outro-token' }));
    expect(queryClient.getQueryData(['loans'])).toEqual([{ id: 'l1' }]);

    // Saiu: o cache vai embora.
    act(() => emit(null));
    await waitFor(() => expect(queryClient.getQueryData(['loans'])).toBeUndefined());

    // Entrou outra conta com dados em cache de antes: também limpa.
    queryClient.setQueryData(['loans'], [{ id: 'l1' }]);
    act(() => emit({ accessToken: 't2', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } }));
    await waitFor(() => expect(queryClient.getQueryData(['loans'])).toBeUndefined());
  });
});

describe('AppProviders: outra conta entra no lugar da atual sem uma saída normal (CodeRabbit, PR #53)', () => {
  const BIA: AuthSession = { accessToken: 'tok-b', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } };
  let unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe');
  let auth: ReturnType<typeof useAuth>;
  let api: ApiClient;
  function Probe() {
    auth = useAuth();
    api = useApi();
    return null;
  }

  beforeEach(() => {
    vi.spyOn(browserPushClient, 'support').mockReturnValue('supported');
    unsubscribe = vi.spyOn(browserPushClient, 'unsubscribe').mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  /** O api-client e o AuthProvider de verdade, ligados como no app; só a rede e o provedor de identidade são falsos. */
  async function start() {
    let answer = (_res: Response) => {};
    const fetchFn = vi.fn((..._args: Parameters<typeof fetch>) => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal('fetch', fetchFn);
    const { gateway, emit } = fakeGateway(signedIn());
    const env = { VITE_API_URL: 'http://api', VITE_SUPABASE_URL: 'http://auth', VITE_SUPABASE_ANON_KEY: 'anon' };
    render(<AppProviders env={env} gateway={gateway}><Probe /></AppProviders>);
    await waitFor(() => expect(auth.status).toBe('signed-in'));
    return { gateway, emit, fetchFn, answer: (status: number) => answer(new Response('{}', { status })) };
  }

  it.each([
    ['direto', [BIA]],
    ['depois de a sessão anterior cair', [null, BIA]],
  ])('%s: o 401 atrasado da anterior não derruba a nova, e os avisos da anterior saem do aparelho', async (_name, changes) => {
    const { gateway, emit, fetchFn, answer } = await start();
    const late = api.get('/accounts').catch((err: unknown) => err);
    await waitFor(() => expect(fetchFn).toHaveBeenCalled());
    expect(new Headers(fetchFn.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer tok');
    for (const next of changes) act(() => emit(next));
    await act(async () => {
      answer(401);
      expect(await late).toMatchObject({ status: 401 });
    });
    expect(auth.user?.id).toBe('u9');
    expect(gateway.signOut).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('sem nenhum 401: os avisos da anterior saem do aparelho do mesmo jeito', async () => {
    const { emit } = await start();
    act(() => emit(BIA));
    expect(auth.user?.id).toBe('u9');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('Ana, Bia e Ana de novo, e o navegador não cancelou na entrada da Bia: os avisos dela saem na volta da Ana (CodeRabbit, PR #59)', async () => {
    const { emit } = await start();
    unsubscribe.mockRejectedValueOnce(new Error('sem rede'));
    await act(async () => emit(BIA));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await act(async () => emit(signedIn()));
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('fincontrol-conta-do-aparelho')).toBe('u1');
  });

  it('outra conta entra enquanto uma saída sem sessão limpa os avisos: ela continua registrada no aparelho (CodeRabbit, PR #59)', async () => {
    const { emit } = await start();
    act(() => emit(null));
    let cleaned = () => {};
    unsubscribe.mockImplementationOnce(() => new Promise((resolve) => (cleaned = () => resolve(null))));
    let leaving = Promise.resolve();
    act(() => void (leaving = auth.signOut()));
    await act(async () => emit(BIA));
    await act(async () => {
      cleaned();
      await leaving;
    });
    expect(auth.user?.id).toBe('u9');
    expect(localStorage.getItem('fincontrol-conta-do-aparelho')).toBe('u9');
  });

  it('as conversas do assistente das outras contas saem da aba, e a da conta atual fica', async () => {
    const { emit } = await start();
    for (const key of ['fincontrol:assistente:u1', 'fincontrol:assistente:u5', 'fincontrol:assistente:u9', 'outra-coisa']) sessionStorage.setItem(key, '[]');
    act(() => emit(BIA));
    expect(Object.keys(sessionStorage).sort()).toEqual(['fincontrol:assistente:u9', 'outra-coisa']);
  });

  it('a mesma conta com o token renovado: os avisos e a conversa ficam', async () => {
    const { emit } = await start();
    sessionStorage.setItem('fincontrol:assistente:u1', '[]');
    act(() => emit({ ...signedIn(), accessToken: 'tok-novo' }));
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('fincontrol:assistente:u1')).toBe('[]');
  });

  it('entrar depois de uma saída normal não mexe de novo nos avisos', async () => {
    const { emit } = await start();
    await act(() => auth.signOut());
    act(() => emit(BIA));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  describe('o plano de quitação sai do navegador junto com a conta', () => {
    const plan = (id: string) => `fincontrol-plano-quitacao:${id}`;
    const plans = () => Object.keys(localStorage).filter((key) => key.startsWith('fincontrol-plano-quitacao')).sort();
    const fill = () => ['u1', 'u5', 'u9'].forEach((id) => localStorage.setItem(plan(id), '{"overrides":{}}'));

    it('na saída', async () => {
      await start();
      fill();
      await act(() => auth.signOut());
      expect(plans()).toEqual([]);
    });

    it('na troca de conta: só o da atual fica', async () => {
      const { emit } = await start();
      fill();
      act(() => emit(BIA));
      expect(plans()).toEqual([plan('u9')]);
    });

    it('com o token só renovado, ele continua', async () => {
      const { emit } = await start();
      fill();
      act(() => emit({ ...signedIn(), accessToken: 'tok-novo' }));
      expect(plans()).toContain(plan('u1'));
    });
  });

  describe('a página recarrega no meio da troca (privacidade, item 2)', () => {
    const CHATS = ['fincontrol:assistente:u1', 'fincontrol:assistente:u9'];
    const chats = () => Object.keys(sessionStorage).sort();
    const env = { VITE_API_URL: 'http://api', VITE_SUPABASE_URL: 'http://auth', VITE_SUPABASE_ANON_KEY: 'anon' };

    /** A Ana usa o app, `leave` acontece, e a página abre de novo com a sessão `next`. */
    async function reload(next: AuthSession | null, leave: (emit: (s: AuthSession | null) => void) => void | Promise<void> = () => {}) {
      const { emit } = await start();
      await act(async () => leave(emit));
      cleanup();
      const before = unsubscribe.mock.calls.length;
      CHATS.forEach((key) => sessionStorage.setItem(key, '[]'));
      const again = fakeGateway(next);
      render(<AppProviders env={env} gateway={again.gateway}><Probe /></AppProviders>);
      await waitFor(() => expect(auth.status).toBe(next ? 'signed-in' : 'signed-out'));
      return { emit: again.emit, cleaned: () => unsubscribe.mock.calls.length - before };
    }

    it('a sessão caiu e a página abre sem sessão: os avisos e as conversas saem na hora, e uma vez só', async () => {
      const { emit, cleaned } = await reload(null, (e) => e(null));
      await waitFor(() => expect(cleaned()).toBe(1));
      expect(chats()).toEqual([]);
      await act(async () => emit(BIA));
      expect(cleaned()).toBe(1);
    });

    it('a página já abre com outra conta: os avisos e as conversas da anterior saem, e a conversa da atual fica', async () => {
      const { cleaned } = await reload(BIA);
      expect(cleaned()).toBe(1);
      expect(chats()).toEqual([CHATS[1]]);
    });

    it('o navegador não conseguiu cancelar os avisos: tenta de novo na próxima abertura', async () => {
      const { cleaned } = await reload(BIA, async (e) => {
        unsubscribe.mockRejectedValueOnce(new Error('sem rede'));
        e(BIA);
      });
      expect(cleaned()).toBe(1);
    });

    it('Ana, Bia e Ana de novo, sem conseguir cancelar em nenhuma troca: os avisos da Bia saem na próxima abertura (CodeRabbit, PR #59)', async () => {
      const { cleaned } = await reload(signedIn(), async (e) => {
        unsubscribe.mockRejectedValue(new Error('sem rede'));
        e(BIA);
        e(signedIn());
        await new Promise((r) => setTimeout(r, 0));
        unsubscribe.mockResolvedValue(null);
      });
      expect(cleaned()).toBe(1);
    });

    it('a mesma conta, ou outra depois de uma saída normal: os avisos ficam como estão', async () => {
      expect((await reload(signedIn())).cleaned()).toBe(0);
      cleanup();
      expect((await reload(BIA, () => auth.signOut())).cleaned()).toBe(0);
    });

    it('saiu por outra aba e a mesma conta voltou: ela continua lembrada depois da recarga', async () => {
      const { cleaned } = await reload(BIA, (e) => {
        localStorage.removeItem('fincontrol-conta-do-aparelho'); // a outra aba limpou os avisos e saiu
        e(null);
        e(signedIn());
      });
      expect(cleaned()).toBe(1);
    });

    it('sem rede, com a sessão ainda guardada no navegador: nada é limpo', async () => {
      localStorage.setItem('sb-projeto-auth-token', '{}');
      const { cleaned } = await reload(null);
      await act(async () => {});
      expect(cleaned()).toBe(0);
      expect(chats()).toEqual(CHATS);
    });
  });

  describe('a saída também apaga a inscrição no servidor (privacidade, item 1)', () => {
    const ENDPOINT = 'https://push/abc';
    afterEach(() => {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, 'serviceWorker');
    });

    /** O navegador inscrito, com o push-client de verdade; cancelar no navegador falha. */
    function subscribed() {
      unsubscribe.mockRestore();
      const cancel = vi.fn(async () => Promise.reject(new Error('sem rede')));
      const getSubscription = async () => ({ endpoint: ENDPOINT, unsubscribe: cancel });
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription } }) } });
      return cancel;
    }

    it('com o token ainda válido, antes do logout, mesmo se o navegador não conseguir cancelar', async () => {
      const cancel = subscribed();
      const { gateway, fetchFn, answer } = await start();
      let leaving = Promise.resolve();
      act(() => void (leaving = auth.signOut()));
      await waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
      const [url, init] = fetchFn.mock.calls[0]!;
      expect([init?.method, url]).toEqual(['POST', 'http://api/push/unsubscribe']);
      expect(init?.body).toBe(JSON.stringify({ endpoint: ENDPOINT }));
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
      expect(gateway.signOut).not.toHaveBeenCalled();
      await act(async () => {
        answer(200);
        await leaving;
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(gateway.signOut).toHaveBeenCalledTimes(1);
      expect(auth.status).toBe('signed-out');
    });

    it('o servidor recusa (401) ou não responde: a pessoa sai mesmo assim', async () => {
      subscribed();
      const refused = await start();
      let leaving = Promise.resolve();
      act(() => void (leaving = auth.signOut()));
      await waitFor(() => expect(refused.fetchFn).toHaveBeenCalledTimes(1));
      await act(async () => {
        refused.answer(401);
        await leaving;
      });
      expect(auth.status).toBe('signed-out');
      expect(refused.gateway.signOut).toHaveBeenCalledTimes(1);

      act(() => refused.emit(signedIn()));
      vi.useFakeTimers();
      act(() => void (leaving = auth.signOut()));
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      expect(refused.fetchFn).toHaveBeenCalledTimes(2);
      expect(auth.status).toBe('signed-out');
    });
  });
});
