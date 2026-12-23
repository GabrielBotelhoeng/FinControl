import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../test/render';
import PrivacyPage from './privacy-page';

describe('PrivacyPage', () => {
  it('explica dados coletados, exclusão da conta, direitos e contato', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Política de Privacidade' })).toBeInTheDocument();
    for (const section of ['Quais dados coletamos', 'Como usamos os dados', 'Com quem compartilhamos', 'Por quanto tempo guardamos', 'Seus direitos']) {
      expect(screen.getByRole('heading', { level: 2, name: section })).toBeInTheDocument();
    }
    expect(screen.getByText(/Excluir minha conta/)).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'botelhog45@gmail.com' })) {
      expect(link).toHaveAttribute('href', 'mailto:botelhog45@gmail.com');
    }
    expect(screen.getByRole('link', { name: /Voltar/ })).toHaveAttribute('href', '/entrar');
  });

  it('diz que os pagamentos são do Mercado Pago e que não guardamos o cartão (M11)', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    expect(await screen.findByText(/Mercado Pago:/)).toBeInTheDocument();
    expect(screen.getByText(/não guarda os dados do cartão/)).toBeInTheDocument();
  });

  it('informa a base legal de cada finalidade (LGPD art. 7º)', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    // Cada base precisa estar no item da sua finalidade, não só em algum lugar da página.
    const account = (await screen.findByText(/Conta, finanças e demonstração:/)).closest('li');
    const security = screen.getByText(/Segurança:/).closest('li');
    expect(account).toHaveTextContent(/execução do serviço que você solicitou \(art\. 7º, V\)/);
    expect(security).toHaveTextContent(/legítimo interesse \(art\. 7º, IX\)/);
    expect(account).not.toHaveTextContent(/legítimo interesse/);
    expect(screen.getAllByText(/Assistente com IA:/)[1]!.closest('li')).toHaveTextContent(/consentimento \(art\. 7º, I\)/);
  });

  it('explica o que vai para a Anthropic no assistente e como retirar o consentimento', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    const anthropic = (await screen.findByText(/^Anthropic:/)).closest('li');
    expect(anthropic).toHaveTextContent(/Estados Unidos/);
    expect(anthropic).toHaveTextContent(/não usa esses dados para treinar/);
    expect(anthropic).toHaveTextContent(/Retirar consentimento/);
  });

  it('diz que o app é para maiores de 18 e onde cada provedor processa os dados', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    expect(await screen.findByText(/destinado a maiores de 18 anos/)).toBeInTheDocument();
    const vercel = screen.getByText(/^Vercel:/).closest('li');
    expect(vercel).toHaveTextContent(/São Paulo/);
    expect(vercel).toHaveTextContent(/Estados Unidos/);
    expect(screen.getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', '/termos');
  });

  it('diz quando a inscrição dos avisos pode continuar no servidor depois da saída (CodeRabbit, PR #59)', async () => {
    renderApp(<PrivacyPage />, { route: '/privacidade', path: '/privacidade' });
    const server = (await screen.findAllByText(/Avisos no celular e no navegador:/))[0]!.closest('li');
    expect(server).toHaveTextContent(/sessão expirar/);
    expect(server).toHaveTextContent(/pedido para apagá-la falhar/);
    expect(server).toHaveTextContent(/pode ficar no servidor e é apagada em um envio posterior, se for identificada como inválida ou se o envio falhar após mais de 30 dias sem sucesso/);
  });
});
