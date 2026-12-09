import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { formatBRL } from '../../lib/format';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { APP_PLANS, yearlyPerMonthCents } from './app-plans';
import PlansPage from './plans-page';
import { ProOnly } from './pro-only';
import { PRO_COPY } from './upgrade-preview';

const ESSENTIAL: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'active',
  plan: 'essential',
  billingCycle: 'monthly',
  enforced: true,
  proData: { assets: 3, debts: 1, loans: 0, transactions: 42 },
};

const norm = (s: string | null) => (s ?? '').replace(/\s/g, ' ');

describe('cadeado do Pro (sub-projeto 24, P7)', () => {
  it('no Essencial, o menu marca os recursos do Pro', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': ESSENTIAL }) });
    const desktop = await screen.findByRole('navigation', { name: 'Principal' });
    expect(await within(desktop).findByRole('link', { name: /Patrimônio.*plano Pro/ })).toBeInTheDocument();
    expect(within(desktop).getByRole('link', { name: /Assistente.*plano Pro/ })).toBeInTheDocument();
    expect(within(desktop).getByRole('link', { name: 'Lançamentos' })).toBeInTheDocument();
  });

  it('no Pro, nenhum cadeado', async () => {
    renderApp(<AppShell />, { path: '/*' });
    const desktop = await screen.findByRole('navigation', { name: 'Principal' });
    expect(await within(desktop).findByRole('link', { name: 'Patrimônio' })).toBeInTheDocument();
  });

  it('a tela do Pro vira a prévia com a contagem real e o "Fazer upgrade"; os dados não aparecem', async () => {
    renderApp(
      <ProOnly feature="netWorth">
        <p>conteúdo do patrimônio</p>
      </ProOnly>,
      { api: fakeApi({ 'GET /me/subscription': ESSENTIAL }), extraRoutes: { '/planos': <p>tela de planos</p> } },
    );
    expect(await screen.findByRole('heading', { name: 'Patrimônio é do plano Pro' })).toBeInTheDocument();
    expect(screen.getByText('Seus 3 bens continuam guardados. No Pro, está tudo lá.')).toBeInTheDocument();
    expect(screen.queryByText('conteúdo do patrimônio')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Fazer upgrade' }));
    expect(await screen.findByText('tela de planos')).toBeInTheDocument();
  });

  it('a contagem concorda com o número (1 bem, 1 lançamento) e some quando não há nada', () => {
    const one = { assets: 1, debts: 0, loans: 0, transactions: 1 };
    expect(PRO_COPY.netWorth.count(one)).toBe('Seu bem continua guardado. No Pro, está tudo lá.');
    expect(PRO_COPY.exports.count(one)).toBe('Seu lançamento vira um relatório em PDF e uma planilha com as análises.');
    expect(PRO_COPY.debts.count(one)).toBeNull();
  });

  it('no Pro, mostra a tela de verdade', async () => {
    renderApp(
      <ProOnly feature="netWorth">
        <p>conteúdo do patrimônio</p>
      </ProOnly>,
    );
    expect(await screen.findByText('conteúdo do patrimônio')).toBeInTheDocument();
  });
});

describe('tela de planos (sub-projeto 24, P1)', () => {
  it('o anual por mês arredonda para cima, para nunca anunciar mais barato do que é (10990 → 916, 19990 → 1666)', async () => {
    expect(yearlyPerMonthCents({ ...APP_PLANS[0]!, yearlyCents: 10990 })).toBe(916);
    expect(yearlyPerMonthCents({ ...APP_PLANS[1]!, yearlyCents: 19990 })).toBe(1666);
    renderApp(<PlansPage />);
    // Sub-projeto 25: o anual aparece pela chave Mensal/Anual.
    await userEvent.click(await screen.findByRole('radio', { name: 'Anual' }));
    const essential = screen.getByRole('listitem', { name: 'Essencial' });
    expect(norm(essential.textContent)).toContain(norm(`${formatBRL(916)} por mês`));
    expect(norm(screen.getByRole('listitem', { name: 'Pro' }).textContent)).toContain(norm(`${formatBRL(1666)} por mês`));
  });

  it('mostra Essencial e Pro com os preços de P1, sem plano grátis, e a contagem do teste', async () => {
    renderApp(<PlansPage />, {
      api: fakeApi({ 'GET /me/subscription': { ...PRO_SUBSCRIPTION, status: 'trial', plan: 'pro', trialDaysLeft: 3, enforced: true } }),
    });
    expect(await screen.findByText('Você está no teste do Pro: faltam 3 dias.')).toBeInTheDocument();
    const essential = screen.getByRole('listitem', { name: 'Essencial' });
    const pro = screen.getByRole('listitem', { name: 'Pro' });
    expect(norm(essential.textContent)).toContain(norm(formatBRL(1099)));
    expect(norm(pro.textContent)).toContain(norm(formatBRL(1999)));
    expect(screen.queryByText('Grátis')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Anual' }));
    expect(norm(essential.textContent)).toContain(norm(formatBRL(10990)));
    expect(norm(pro.textContent)).toContain(norm(formatBRL(19990)));
  });
});
