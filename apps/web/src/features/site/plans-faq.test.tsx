import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeApi, fakeGateway } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { APP_PLANS } from '../subscription/app-plans';
import { SiteDemoProvider } from './demo-context';
import { FAQ } from './faq-data';
import { Pricing } from './plans';
import { BILLING_LIVE } from './pricing';
import { renderSitePage } from './render-site';

const renderSite = (opts: Parameters<typeof renderSitePage>[0] = {}) => renderSitePage({ gateway: fakeGateway(null).gateway, ...opts });

/** Compara textos de dinheiro ignorando o tipo de espaço (o formatador usa espaço não separável). */
const norm = (text: string | null | undefined) => (text ?? '').replace(/\s/g, ' ');
const price = (id: string) => norm(screen.getByTestId(`preco-${id}`).textContent);

describe('planos (sub-projeto 26: preços da fonte única)', () => {
  it('Essencial e Pro com os preços de PLAN_PRICES_CENTS e as listas do app, sem o selo de provisório', async () => {
    await renderSite();
    expect(screen.queryByText('Preços de lançamento, provisórios')).not.toBeInTheDocument();
    expect(price('essential')).toContain('R$ 10,99');
    expect(price('pro')).toContain('R$ 19,99');
    const pro = screen.getByRole('article', { name: 'Pro' });
    for (const f of APP_PLANS.find((p) => p.id === 'pro')!.features) expect(within(pro).getByText(f)).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Completo' })).not.toBeInTheDocument();
  });

  it('com a cobrança ainda desligada (BILLING_LIVE falso), avisa que hoje tudo é grátis', async () => {
    expect(BILLING_LIVE).toBe(false);
    await renderSite();
    expect(screen.getByText('Hoje todos os recursos estão liberados de graça.')).toBeInTheDocument();
  });

  it('com a cobrança ligada (BILLING_LIVE verdadeiro), o aviso de grátis some', () => {
    renderApp(
      <SiteDemoProvider>
        <Pricing live />
      </SiteDemoProvider>,
    );
    expect(screen.queryByText('Hoje todos os recursos estão liberados de graça.')).not.toBeInTheDocument();
    expect(price('pro')).toContain('R$ 19,99');
  });

  it('a chave troca mensal ↔ anual (anual = pague 10, leve 12), pelo clique e pelas setas do teclado', async () => {
    await renderSite();
    const group = screen.getByRole('radiogroup', { name: 'Forma de pagamento' });
    expect(price('pro')).toMatch(/por mês/);

    await userEvent.click(within(group).getByRole('radio', { name: /Anual/ }));
    expect(within(group).getByRole('radio', { name: /Anual/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: /Anual/ })).toHaveTextContent('2 meses grátis');
    expect(price('essential')).toContain('R$ 109,90');
    expect(price('pro')).toContain('R$ 199,90');
    expect(price('pro')).toMatch(/por ano/);
    expect(price('pro')).toContain('R$ 16,66 por mês');

    await userEvent.keyboard('{ArrowLeft}');
    expect(within(group).getByRole('radio', { name: 'Mensal' })).toHaveAttribute('aria-checked', 'true');
    expect(price('pro')).toMatch(/por mês/);
  });

  it('os botões dos planos abrem a demo', async () => {
    const { gateway } = fakeGateway(null);
    const api = fakeApi({ 'POST /demo/seed': { seeded: true } });
    await renderSite({ gateway, api });
    await userEvent.click(screen.getByRole('button', { name: 'Experimentar o Pro' }));
    expect(gateway.signInAnonymously).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/demo/seed', undefined);
  });
});

describe('perguntas', () => {
  it('lista todas as perguntas fechadas, e o acordeão abre e fecha pelo teclado', async () => {
    await renderSite();
    const section = document.getElementById('perguntas')!;
    const buttons = within(section).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(FAQ.map((f) => f.question));
    const first = buttons[0]!;
    expect(first).toHaveAttribute('aria-expanded', 'false');
    const panel = document.getElementById(first.getAttribute('aria-controls')!)!;
    expect(panel).toHaveAttribute('inert');

    first.focus();
    await userEvent.keyboard('{Enter}');
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('inert');
    expect(panel).toHaveTextContent(FAQ[0]!.answer);

    await userEvent.keyboard(' ');
    expect(first).toHaveAttribute('aria-expanded', 'false');
  });

  it('"O FinControl é grátis?" fala dos planos de hoje (Essencial e Pro), não do antigo "Completo" (sub-projeto 26)', () => {
    expect(FAQ.some((f) => /Completo/.test(f.answer))).toBe(false);
    const free = FAQ.find((f) => f.question === 'O FinControl é grátis?')!;
    expect(free.answer).toMatch(/Hoje todos os recursos estão liberados de graça/);
    expect(free.answer).toMatch(/Essencial e o Pro/);
  });

  it('explica o desconto do upgrade do Essencial anual para o Pro anual (sub-projeto 26, U8)', async () => {
    await renderSite();
    const section = document.getElementById('perguntas')!;
    const question = within(section).getByRole('button', { name: /Essencial anual para o Pro/ });
    await userEvent.click(question);
    const panel = document.getElementById(question.getAttribute('aria-controls')!)!;
    expect(panel).toHaveTextContent(/só a diferença/);
    expect(panel).toHaveTextContent(/dias que faltam/);
    expect(panel).toHaveTextContent(/vencimento continua o mesmo/);
  });
});

describe('chamada final', () => {
  it('tem o botão da demo', async () => {
    const { gateway } = fakeGateway(null);
    const api = fakeApi({ 'POST /demo/seed': { seeded: true } });
    await renderSite({ gateway, api });
    const cta = screen.getByRole('region', { name: /Comece agora/ });
    await userEvent.click(within(cta).getByRole('button', { name: 'Experimentar sem cadastro' }));
    expect(gateway.signInAnonymously).toHaveBeenCalledTimes(1);
  });
});
