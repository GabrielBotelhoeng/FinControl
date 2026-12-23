import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, fakeGateway, PRO_SUBSCRIPTION, signedIn } from '../test/fakes';
import { renderApp } from '../test/render';
import { AppShell } from './app-shell';

// Voltar e avançar do navegador, sem clicar em nada (com a folha aberta, o Radix bloqueia cliques fora dela).
let go: (delta: number) => void = () => {};
function HistoryProbe() {
  const navigate = useNavigate();
  go = (delta) => void navigate(delta);
  return null;
}

describe('AppShell', () => {
  it('marca o item ativo com aria-current="page" nas duas navegações', async () => {
    renderApp(<AppShell />, { route: '/contas', path: '/*' });
    const current = await screen.findAllByRole('link', { current: 'page' });
    expect(current.length).toBeGreaterThan(0);
    current.forEach((link) => expect(link).toHaveAccessibleName('Contas'));
  });

  it('mostra o selo "Modo demo" só para usuário anônimo', async () => {
    const demo = renderApp(<AppShell />, { gateway: fakeGateway(signedIn(true)).gateway, path: '/*' });
    expect(await screen.findByText('Modo demo')).toBeInTheDocument();
    demo.unmount();
    renderApp(<AppShell />, { path: '/*' });
    await screen.findAllByRole('link', { name: 'Painel' });
    expect(screen.queryByText('Modo demo')).not.toBeInTheDocument();
  });

  it('"Criar conta de verdade" sai da demo e abre o cadastro', async () => {
    const { gateway } = fakeGateway(signedIn(true));
    renderApp(<AppShell />, { gateway, path: '/*', extraRoutes: { '/entrar': <p>Cadastro</p> } });
    await userEvent.click(await screen.findByRole('button', { name: 'Criar conta de verdade' }));
    expect(gateway.signOut).toHaveBeenCalled();
  });

  it('no celular, a barra tem Painel, Lançamentos, Contas, o "+" e o "Mais" (sub-projeto 16, L6)', async () => {
    renderApp(<AppShell />, { path: '/*' });
    const mobile = await screen.findByRole('navigation', { name: 'Principal (celular)' });
    expect(within(mobile).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/', '/lancamentos', '/contas']);
    expect(within(mobile).getByRole('button', { name: 'Novo lançamento' })).toBeInTheDocument();
    expect(within(mobile).getByRole('button', { name: 'Mais' })).toBeInTheDocument();
  });

  it('o menu do computador tem todas as telas; as que saíram da barra do celular ficam na folha "Mais"', async () => {
    renderApp(<AppShell />, { path: '/*' });
    const desktop = await screen.findByRole('navigation', { name: 'Principal' });
    for (const [name, href] of [['Planejamento', '/planejamento'], ['Empréstimos', '/emprestimos'], ['Relatórios', '/relatorios'], ['Categorias', '/categorias']]) {
      expect(within(desktop).getByRole('link', { name })).toHaveAttribute('href', href);
    }
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Principal (celular)' })).getByRole('button', { name: 'Mais' }));
    const more = await screen.findByRole('dialog', { name: 'Mais' });
    expect(within(more).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Planejamento', 'Calendário', 'Empréstimos', 'Dívidas', 'Patrimônio', 'Resumo do mês', 'Relatórios', 'Assistente', 'Categorias', 'Perfil',
    ]);
  });

  it('escolher uma tela no "Mais" abre a tela e fecha a folha', async () => {
    renderApp(<AppShell />, { path: '/*' });
    await userEvent.click(await screen.findByRole('button', { name: 'Mais' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Mais' })).getByRole('link', { name: 'Dívidas' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mais' })).not.toBeInTheDocument());
    // Na tela de Dívidas, o "Mais" fica marcado como a seção atual.
    expect(screen.getByRole('button', { name: 'Mais' }).className).toContain('bg-primary-soft');
  });

  it('voltar e avançar no navegador fecham a folha "Mais" e não a reabrem (CodeRabbit)', async () => {
    renderApp(
      <>
        <AppShell />
        <HistoryProbe />
      </>,
      { route: '/contas', path: '/*' },
    );
    const mobile = await screen.findByRole('navigation', { name: 'Principal (celular)' });
    await userEvent.click(within(mobile).getByRole('link', { name: 'Painel' }));
    await userEvent.click(within(mobile).getByRole('button', { name: 'Mais' }));
    expect(await screen.findByRole('dialog', { name: 'Mais' })).toBeInTheDocument();
    act(() => go(-1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mais' })).not.toBeInTheDocument());
    act(() => go(1));
    await waitFor(() => expect(within(mobile).getByRole('link', { name: 'Painel' })).toHaveAttribute('aria-current', 'page'));
    expect(screen.queryByRole('dialog', { name: 'Mais' })).not.toBeInTheDocument();
  });

  it('voltar no navegador fecha o formulário do "+", como fechava o diálogo de cada página (revisão)', async () => {
    renderApp(
      <>
        <AppShell />
        <HistoryProbe />
      </>,
      { route: '/contas', path: '/*' },
    );
    const mobile = await screen.findByRole('navigation', { name: 'Principal (celular)' });
    await userEvent.click(within(mobile).getByRole('link', { name: 'Painel' }));
    await userEvent.click(within(mobile).getByRole('button', { name: 'Novo lançamento' }));
    expect(await screen.findByRole('dialog', { name: 'Novo lançamento' })).toBeInTheDocument();
    act(() => go(-1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo lançamento' })).not.toBeInTheDocument());
  });

  it('o "Mais" diz ao leitor de tela que está aberto e que a tela atual é dele', async () => {
    renderApp(<AppShell />, { route: '/dividas', path: '/*' });
    const more = await screen.findByRole('button', { name: 'Mais' });
    expect(more).toHaveAttribute('aria-current', 'true');
    expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  it('o "+" da barra abre o novo lançamento em qualquer tela', async () => {
    renderApp(<AppShell />, { route: '/contas', path: '/*' });
    await userEvent.click(await screen.findByRole('button', { name: 'Novo lançamento' }));
    expect(await screen.findByRole('dialog', { name: 'Novo lançamento' })).toBeInTheDocument();
  });

  it('o sino de notificações fica no topo de todas as telas, com os não lidos (N9)', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /notifications': { items: [], unreadCount: 3 } }) });
    expect(await screen.findByRole('link', { name: 'Notificações, 3 não lidas' })).toHaveAttribute('href', '/notificacoes');
  });
});

describe('AppShell: a primeira busca da assinatura falha (E-013)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  let healthy = false;
  /** Abre o app com o servidor da assinatura fora do ar; `asked` guarda quando cada pedido saiu, em segundos. */
  async function start() {
    healthy = false;
    const asked: number[] = [];
    const opened = Date.now();
    const api = fakeApi({
      'GET /me/subscription': () => {
        asked.push(Math.round((Date.now() - opened) / 1000));
        return healthy ? PRO_SUBSCRIPTION : new Error('500');
      },
      'GET /notifications': { items: [], unreadCount: 0 },
    });
    renderApp(<AppShell />, { api, path: '/*' });
    await pass(100);
    return asked;
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('mostra o erro com "Tentar de novo", e as novas tentativas esperam cada vez mais, até 1 minuto', async () => {
    const asked = await start();
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível carregar a sua conta');
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeEnabled();
    expect(screen.queryByRole('status', { name: 'Carregando' })).not.toBeInTheDocument();
    await pass(200_000);
    expect(asked).toEqual([0, 5, 15, 35, 75, 135, 195]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('"Tentar de novo" busca na hora e abre o app; depois disso, nada se repete', async () => {
    const asked = await start();
    healthy = true;
    act(() => screen.getByRole('button', { name: 'Tentar de novo' }).click());
    await pass(100);
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await pass(200_000);
    expect(asked).toEqual([0, 0]);
  });

  it('o servidor volta: a tentativa automática abre o app sozinha', async () => {
    const asked = await start();
    healthy = true;
    await pass(5_000);
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeInTheDocument();
    expect(asked).toEqual([0, 5]);
  });

  it('durante uma nova tentativa, o erro continua na tela, sem voltar ao carregando', async () => {
    let answer = () => {};
    let calls = 0;
    const api = fakeApi({
      'GET /me/subscription': () => {
        calls += 1;
        return calls === 1 ? new Error('500') : new Promise((resolve) => (answer = () => resolve(PRO_SUBSCRIPTION)));
      },
      'GET /notifications': { items: [], unreadCount: 0 },
    });
    renderApp(<AppShell />, { api, path: '/*' });
    await pass(100);
    await pass(5_000);
    expect(calls).toBe(2);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toHaveAttribute('aria-busy', 'true');
    answer();
    await pass(100);
    expect(screen.getByRole('navigation', { name: 'Principal' })).toBeInTheDocument();
  });

  it('"Sair" encerra a sessão uma vez e leva para a entrada, mesmo com o servidor ainda fora do ar', async () => {
    const { gateway } = fakeGateway(signedIn());
    let finish = () => {};
    const leave = gateway.signOut.getMockImplementation()!;
    gateway.signOut.mockImplementation(() => new Promise<void>((resolve) => (finish = () => resolve(leave()))));
    const api = fakeApi({ 'GET /me/subscription': new Error('500'), 'GET /notifications': { items: [], unreadCount: 0 } });
    renderApp(<AppShell />, { gateway, api, route: '/contas', path: '/contas', extraRoutes: { '/entrar': <p>Tela de entrada</p> } });
    await pass(100);
    const button = screen.getByRole('button', { name: 'Sair' });
    expect(screen.getByRole('alert')).toContainElement(button);
    act(() => button.click());
    await pass(100);
    // A saída fala com a rede: enquanto isso, o botão mostra que está saindo e não repete o pedido.
    expect(button).toHaveAttribute('aria-busy', 'true');
    act(() => button.click());
    finish();
    await pass(100);
    expect(gateway.signOut).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Tela de entrada')).toBeInTheDocument();
  });
});
