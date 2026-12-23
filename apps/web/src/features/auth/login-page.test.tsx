import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fakeApi, fakeGateway, signedIn } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { useAuth } from './auth-context';
import { LoginPage } from './login-page';

const home = <p>Painel</p>;
const SessionStatus = () => <p>sessão: {useAuth().status}</p>;

describe('LoginPage', () => {
  it('mostra erro traduzido quando o login falha', async () => {
    const { gateway } = fakeGateway(null);
    gateway.signInWithPassword.mockRejectedValueOnce(new Error('Invalid login credentials'));
    renderApp(<LoginPage />, { gateway, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    await userEvent.type(await screen.findByLabelText('E-mail'), 'ana@exemplo.com');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-errada');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha incorretos.');
  });

  it('valida e-mail e senha antes de chamar o provedor', async () => {
    const { gateway } = fakeGateway(null);
    renderApp(<LoginPage />, { gateway, route: '/entrar', path: '/entrar' });
    await userEvent.click(await screen.findByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Informe um e-mail válido.')).toBeInTheDocument();
    expect(gateway.signInWithPassword).not.toHaveBeenCalled();
  });

  it('entra e vai para o painel', async () => {
    const { gateway } = fakeGateway(null);
    renderApp(<LoginPage />, { gateway, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    await userEvent.type(await screen.findByLabelText('E-mail'), 'ana@exemplo.com');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-segura');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Painel')).toBeInTheDocument();
  });

  it('"Experimentar sem cadastro" entra como anônimo, gera a demo uma vez e trava o botão durante a chamada', async () => {
    const { gateway } = fakeGateway(null);
    let release: () => void = () => {};
    const api = fakeApi({ 'POST /demo/seed': () => new Promise((r) => (release = () => r({ seeded: true }))) });
    renderApp(<LoginPage />, { gateway, api, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    const button = await screen.findByRole('button', { name: /Experimentar sem cadastro/ });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(button).toBeDisabled();
    release();
    expect(await screen.findByText('Painel')).toBeInTheDocument();
    expect(gateway.signInAnonymously).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/demo/seed', undefined);
  });

  it('se a geração da demo falhar, tentar de novo reaproveita o mesmo usuário anônimo', async () => {
    const { gateway } = fakeGateway(null);
    let attempts = 0;
    const api = fakeApi({ 'POST /demo/seed': () => (++attempts === 1 ? new Error('Falha temporária') : { seeded: true }) });
    renderApp(<LoginPage />, { gateway, api, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    const button = await screen.findByRole('button', { name: /Experimentar sem cadastro/ });

    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(button);

    expect(await screen.findByText('Painel')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(gateway.signInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('o erro da demo some ao trocar para "Criar conta" e ao pedir a redefinição de senha', async () => {
    const { gateway } = fakeGateway(null);
    const api = fakeApi({ 'POST /demo/seed': () => new Error('Falha temporária') });
    renderApp(<LoginPage />, { gateway, api, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    const demo = await screen.findByRole('button', { name: /Experimentar sem cadastro/ });

    await userEvent.click(demo);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Criar conta' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Entrar' }));
    await userEvent.click(demo);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('E-mail'), 'ana@exemplo.com');
    await userEvent.click(screen.getByRole('button', { name: 'Esqueci a senha' }));
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('com sessão de usuário cadastrado, a demo ainda entra como anônimo (não gera demo na conta real)', async () => {
    const { gateway } = fakeGateway(signedIn(false));
    const api = fakeApi({ 'POST /demo/seed': { seeded: true } });
    renderApp(<LoginPage />, { gateway, api, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    await userEvent.click(await screen.findByRole('button', { name: /Experimentar sem cadastro/ }));
    expect(await screen.findByText('Painel')).toBeInTheDocument();
    expect(gateway.signInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('cria conta e avisa para confirmar o e-mail', async () => {
    const { gateway } = fakeGateway(null);
    renderApp(<LoginPage />, { gateway, route: '/entrar?modo=cadastro', path: '/entrar' });
    await userEvent.type(await screen.findByLabelText('Nome'), 'Ana Lúcia');
    await userEvent.type(screen.getByLabelText('E-mail'), 'ana@exemplo.com');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-segura');
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    await waitFor(() => expect(gateway.signUp).toHaveBeenCalledWith('ana@exemplo.com', 'senha-segura', 'Ana Lúcia'));
    expect(await screen.findByText(/Enviamos um link de confirmação/)).toBeInTheDocument();
  });
});

describe('RequireAuth', () => {
  it('redireciona para /entrar sem sessão e mostra o conteúdo com sessão', async () => {
    const { RequireAuth } = await import('./require-auth');
    const { gateway } = fakeGateway(null);
    renderApp(<RequireAuth><p>Segredo</p></RequireAuth>, { gateway, route: '/contas', path: '/contas', extraRoutes: { '/entrar': <p>Tela de entrada</p> } });
    expect(await screen.findByText('Tela de entrada')).toBeInTheDocument();
    vi.restoreAllMocks();
  });
});

describe('LoginPage — privacidade', () => {
  it('avisa a idade mínima e liga para os termos e a política de privacidade', async () => {
    renderApp(<LoginPage />, { gateway: fakeGateway(null).gateway, route: '/entrar', path: '/entrar' });
    // O aviso aparece junto da demo (no celular ela vem antes do painel) e junto do formulário.
    const demo = await screen.findByRole('button', { name: /Experimentar sem cadastro/ });
    expect(demo.closest('section')).toHaveTextContent(/declara ter 18 anos ou mais/);
    expect(screen.getAllByText(/declara ter 18 anos ou mais/)).toHaveLength(2);
    for (const link of screen.getAllByRole('link', { name: 'Termos de Uso' })) expect(link).toHaveAttribute('href', '/termos');
    for (const link of screen.getAllByRole('link', { name: 'Política de privacidade' })) expect(link).toHaveAttribute('href', '/privacidade');
  });
});

describe('acorda a API ao abrir a entrada (E-014)', () => {
  const health = (api: ReturnType<typeof fakeApi>) => api.get.mock.calls.filter(([path]) => path === '/health');

  it.each(['/entrar', '/entrar?modo=cadastro'])('%s pede /health uma vez só, mesmo com a tela renderizando de novo', async (route) => {
    const api = fakeApi({ 'GET /health': { status: 'ok' } });
    renderApp(<StrictMode><LoginPage /></StrictMode>, { gateway: fakeGateway(null).gateway, api, route, path: '/entrar' });
    await waitFor(() => expect(health(api)).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: /^(Entrar|Criar conta)$/ }));
    expect(await screen.findByText('Informe um e-mail válido.')).toBeInTheDocument();
    expect(health(api)).toHaveLength(1);
  });

  it.each([
    ['a API não responde', () => new Promise(() => {})],
    ['a API falha', () => new Error('Sem conexão')],
  ])('quando %s, o login segue e nenhum erro aparece', async (_case, answer) => {
    const api = fakeApi({ 'GET /health': answer });
    renderApp(<LoginPage />, { gateway: fakeGateway(null).gateway, api, route: '/entrar', path: '/entrar', extraRoutes: { '/': home } });
    await waitFor(() => expect(health(api)).toHaveLength(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('E-mail'), 'ana@exemplo.com');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-segura');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Painel')).toBeInTheDocument();
  });

  it('com sessão aberta, como a da demo, não pede: a API já está em uso', async () => {
    const api = fakeApi({ 'GET /health': { status: 'ok' } });
    renderApp(<><LoginPage /><SessionStatus /></>, { gateway: fakeGateway(signedIn(true)).gateway, api, route: '/entrar', path: '/entrar' });
    expect(await screen.findByText('sessão: signed-in')).toBeInTheDocument();
    expect(health(api)).toHaveLength(0);
  });
});
