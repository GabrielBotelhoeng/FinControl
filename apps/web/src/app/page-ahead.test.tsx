import type { SubscriptionDTO } from '@fincontrol/shared';
import { useQueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useRoutes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useSubscribe } from '../features/subscription/billing-api';
import { rememberedPlan, rememberPlan } from '../features/subscription/plan-memory';
import { fakeApi, fakeGateway, PRO_SUBSCRIPTION, signedIn } from '../test/fakes';
import { renderApp } from '../test/render';
import { APP_PAGES, CalendarPage } from './pages';
import { ClearCacheOnUserChange } from './providers';
import { routes } from './routes';

const BLOCKED: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'expired', plan: 'blocked', enforced: true, deleteAt: '2026-12-31T15:00:00.000Z', daysUntilDelete: 12 };
const ESSENTIAL: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'active', plan: 'essential', enforced: true };
const INCOMPLETE: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'incomplete', plan: 'blocked', enforced: true };

const AppRoutes = () => useRoutes(routes);
const never = () => new Promise(() => {});

/** O app de verdade (rotas, portão e telas); a assinatura responde quando o teste manda e os dados nunca chegam. */
async function openApp(route: string) {
  let answer: (s: SubscriptionDTO) => void = () => {};
  const subscription = new Promise<SubscriptionDTO>((resolve) => (answer = resolve));
  const api = fakeApi({ 'GET /me/subscription': () => subscription, 'GET /': never });
  const { queryClient } = renderApp(<AppRoutes />, { api, route, gateway: fakeGateway(signedIn()).gateway });
  const asked = () => api.get.mock.calls.map(([path, query]) => `${path} ${JSON.stringify(query ?? {})}`).sort();
  await waitFor(() => expect(asked()).toContain('/me/subscription {}'), { timeout: 5000 });
  return { api, asked, queryClient, answer: (s: SubscriptionDTO) => act(async () => answer(s)) };
}

const ONLY_SUBSCRIPTION = ['/me/subscription {}'];
const BELL = '/notifications {}';
const PROFILE = '/me {}';

describe('dados da página em paralelo com a assinatura (sub-projeto 28)', () => {
  // Os pedaços do app carregados antes: o tempo dos testes não depende da velocidade dos imports.
  beforeAll(async () => {
    await Promise.all([import('./app-shell'), ...APP_PAGES.map(({ page }) => page.preload())]);
  }, 60_000);
  afterEach(() => vi.restoreAllMocks());

  it.each([
    '/', '/lancamentos', '/lancamentos?mes=2026-10', '/importar', '/contas', '/cartoes/c1', '/emprestimos', '/emprestimos/l1', '/dividas', '/dividas/plano',
    '/dividas/d1', '/patrimonio', '/calendario', '/calendario?mes=2026-10', '/planejamento', '/planejamento?aba=metas', '/relatorios', '/resumo',
    '/notificacoes', '/assistente', '/categorias', '/perfil',
  ])('%s: os pedidos da página saem antes de a assinatura responder, e a página não repete nenhum', async (route) => {
    rememberPlan('u1', PRO_SUBSCRIPTION, 1);
    const app = await openApp(route);
    const ahead = app.asked();
    // A tela de notificações só usa a lista do sino, que nunca é adiantada.
    if (route !== '/notificacoes') expect(ahead.length).toBeGreaterThan(1);
    // Ler os avisos grava no banco (a primeira vez que cada um foi visto): só o sino pede, quando monta (CodeRabbit, PR #53).
    expect(ahead).not.toContain(BELL);
    // Os dados pessoais esperam o portão: uma conta bloqueada não os recebe (CodeRabbit, PR #53).
    expect(ahead).not.toContain(PROFILE);
    // O portão continua fechado: nada do app aparece antes da resposta.
    expect(screen.queryByRole('navigation', { name: 'Principal' })).not.toBeInTheDocument();
    await app.answer(PRO_SUBSCRIPTION);
    expect(await screen.findByRole('navigation', { name: 'Principal' })).toBeInTheDocument();
    const onMount = route === '/perfil' ? [BELL, PROFILE] : [BELL];
    await waitFor(() => expect(app.asked()).toEqual([...ahead, ...onMount].sort()));
  }, 15_000);

  it.each([['/dividas', '/debts/..%2Fme'], ['/emprestimos', '/loans/..%2Fme'], ['/cartoes', '/cards/..%2Fme/invoices']])(
    '%s com barra codificada no id (%s): o id do endereço não vira outro caminho da API (CodeRabbit, PR #53)', async (page, path) => {
      rememberPlan('u1', PRO_SUBSCRIPTION, 1);
      const app = await openApp(`${page}/..%2Fme`);
      expect(app.asked()).toContain(`${path} {}`);
      expect(app.asked().join()).not.toContain('../');
    }, 15_000);

  it('sem lembrança desta conta (primeira visita ou outra pessoa no aparelho), só a assinatura é pedida', async () => {
    rememberPlan('outra-pessoa', PRO_SUBSCRIPTION, 1);
    const app = await openApp('/calendario');
    expect(app.asked()).toEqual(ONLY_SUBSCRIPTION);
    await app.answer(PRO_SUBSCRIPTION);
    await waitFor(() => expect(app.asked().join()).toContain('/calendar '));
  }, 15_000);

  it('bloqueada desde a última visita: a tela de bloqueio aparece, a página não monta e a próxima visita não adianta nada', async () => {
    rememberPlan('u1', PRO_SUBSCRIPTION, 1);
    const app = await openApp('/calendario');
    await app.answer(BLOCKED);
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
    expect(screen.queryByText('Calendário de')).not.toBeInTheDocument();
    document.body.replaceChildren();
    const again = await openApp('/calendario');
    expect(again.asked()).toEqual(ONLY_SUBSCRIPTION);
  }, 15_000);

  it.each([['bloqueada', BLOCKED], ['aguardando pagamento', INCOMPLETE]])('conta %s nunca é lembrada como liberada', async (_name, state) => {
    rememberPlan('u1', PRO_SUBSCRIPTION, 1);
    rememberPlan('u1', state, 2);
    const app = await openApp('/calendario');
    expect(app.asked()).toEqual(ONLY_SUBSCRIPTION);
  }, 15_000);

  it('duas abas: a resposta lenta, pedida antes do bloqueio visto na outra aba, não traz a lembrança de volta; a seguinte traz', async () => {
    rememberPlan('u1', PRO_SUBSCRIPTION, 1);
    const app = await openApp('/calendario');
    const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
    await pause();
    rememberPlan('u1', BLOCKED, Date.now()); // a outra aba
    await pause();
    await app.answer(PRO_SUBSCRIPTION);
    expect(await screen.findByRole('navigation', { name: 'Principal' })).toBeInTheDocument();
    expect(rememberedPlan('u1')).toBeNull();
    // Uma resposta nova, mesmo com o conteúdo igual ao de antes, volta a valer.
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['subscription'] }));
    await waitFor(() => expect(rememberedPlan('u1')).toBe('pro'));
  }, 15_000);

  it('assinou nesta aba: a resposta da cobrança já atualiza a lembrança, sem esperar outra busca da assinatura', async () => {
    let subscribe: ReturnType<typeof useSubscribe>;
    function Probe() {
      subscribe = useSubscribe();
      return null;
    }
    const api = fakeApi({ 'GET /me/subscription': BLOCKED, 'POST /billing/subscribe': PRO_SUBSCRIPTION, 'GET /': never });
    renderApp(<><AppRoutes /><Probe /></>, { api, route: '/calendario' });
    await screen.findByRole('heading', { name: 'Sua assinatura terminou' }, { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await act(() => subscribe.mutateAsync({} as Parameters<typeof subscribe.mutateAsync>[0]));
    await waitFor(() => expect(rememberedPlan('u1')).toBe('pro'));
  }, 15_000);

  it('troca de conta na mesma aba: a resposta da conta anterior não vira lembrança da nova (CodeRabbit, PR #53)', async () => {
    let answers = 0;
    const api = fakeApi({ 'GET /me/subscription': () => (answers++ === 0 ? PRO_SUBSCRIPTION : ESSENTIAL), 'GET /': never });
    const { gateway, emit } = fakeGateway(signedIn());
    const { queryClient } = renderApp(<AppRoutes />, { api, route: '/calendario', gateway });
    await waitFor(() => expect(rememberedPlan('u1')).toBe('pro'), { timeout: 5000 });
    // A conta nova chega com a resposta da anterior ainda no cache.
    act(() => emit({ accessToken: 't9', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } }));
    expect(rememberedPlan('u9')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await act(() => queryClient.invalidateQueries({ queryKey: ['subscription'] }));
    await waitFor(() => expect(rememberedPlan('u9')).toBe('essential'));
  }, 15_000);

  it.each([['depois', true], ['antes', false]])('a cobrança da conta anterior termina %s da consulta da conta nova: a resposta dela é descartada (CodeRabbit, PR #53)', async (_name, consultedFirst) => {
    let subscribe: ReturnType<typeof useSubscribe>;
    function Probe() {
      subscribe = useSubscribe();
      return <ClearCacheOnUserChange queryClient={useQueryClient()} />;
    }
    let user = 'u1';
    let releaseBilling = (_: SubscriptionDTO) => {};
    let releaseB = () => {};
    const waitB = new Promise<void>((resolve) => (releaseB = resolve));
    const api = fakeApi({
      'GET /me/subscription': async () => {
        if (user === 'u1') return BLOCKED;
        await waitB;
        return ESSENTIAL;
      },
      'POST /billing/subscribe': () => new Promise<SubscriptionDTO>((resolve) => (releaseBilling = resolve)),
      'GET /': never,
    });
    const { gateway, emit } = fakeGateway(signedIn());
    const { queryClient } = renderApp(<><Probe /><AppRoutes /></>, { api, route: '/calendario', gateway });
    await screen.findByRole('heading', { name: 'Sua assinatura terminou' }, { timeout: 5000 });

    // A cobrança de A fica no ar, e a conta B entra na mesma aba.
    let billing: Promise<unknown>;
    act(() => void (billing = subscribe.mutateAsync({} as Parameters<typeof subscribe.mutateAsync>[0])));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    user = 'u9';
    act(() => emit({ accessToken: 't9', user: { id: 'u9', email: 'bia@exemplo.com', isAnonymous: false } }));
    const consultedB = () => waitFor(() => expect(queryClient.getQueryData(['subscription'])).toEqual(ESSENTIAL));
    if (consultedFirst) {
      releaseB();
      await consultedB();
      expect(rememberedPlan('u9')).toBe('essential');
    }

    const seen: unknown[] = [];
    const stop = queryClient.getQueryCache().subscribe(() => seen.push(queryClient.getQueryData<SubscriptionDTO>(['subscription'])?.plan));
    await act(async () => {
      releaseBilling(PRO_SUBSCRIPTION);
      await billing;
    });
    releaseB();
    await consultedB();
    stop();
    expect(seen).not.toContain('pro');
    await waitFor(() => expect(rememberedPlan('u9')).toBe('essential'));
  }, 15_000);

  it('no Essencial, os dados das telas do Pro não são pedidos (a API responderia 402)', async () => {
    rememberPlan('u1', ESSENTIAL, 1);
    const app = await openApp('/patrimonio');
    expect(app.asked()).toEqual(ONLY_SUBSCRIPTION);
  }, 15_000);

  it('cada caminho adianta a mesma tela que a rota desenha', () => {
    const children = routes.find((r) => r.path === '/')!.children!.filter((r) => r.path !== '*');
    const drawn = children.map((r) => {
      // page(<Tela />) ou page(<ProOnly><Tela /></ProOnly>)
      const inside = (r.element as ReactElement<{ children: ReactElement<{ children?: ReactElement }> }>).props.children;
      return { path: `/${r.path ?? ''}`, page: (inside.props.children ?? inside).type };
    });
    const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
    expect([...APP_PAGES].sort(byPath)).toEqual(drawn.sort(byPath));
  });

  it('o pedaço da página é pedido sem esperar a assinatura (senão o React segura a troca do esqueleto por 300 ms)', async () => {
    const preload = vi.spyOn(CalendarPage, 'preload');
    renderApp(<AppRoutes />, { route: '/calendario', api: fakeApi({ 'GET /me/subscription': never }) });
    await waitFor(() => expect(preload).toHaveBeenCalled());
  });

  it('sem sessão, nenhum pedaço do app é adiantado', async () => {
    const preload = vi.spyOn(CalendarPage, 'preload');
    renderApp(<AppRoutes />, { route: '/calendario', gateway: fakeGateway(null).gateway });
    await screen.findByLabelText('E-mail', undefined, { timeout: 5000 });
    expect(preload).not.toHaveBeenCalled();
  }, 15_000);
});
