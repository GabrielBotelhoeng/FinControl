import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import DashboardPage from '../dashboard/dashboard-page';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { formatDayMonth } from './blocked-screen';

const BLOCKED: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'expired',
  plan: 'blocked',
  enforced: true,
  deleteAt: '2026-12-31T15:00:00.000Z',
  daysUntilDelete: 12,
};
const TRIAL: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'trial', enforced: true, trialEndsAt: '2026-12-09T15:00:00.000Z', trialDaysLeft: 5 };

describe('faixa do teste e bloqueio (sub-projeto 24)', () => {
  it('no teste, a faixa mostra os dias que faltam', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': TRIAL }) });
    expect(await screen.findByText('Teste do Pro: faltam 5 dias')).toBeInTheDocument();
  });

  it('com a chave desligada, sem faixa', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': { ...TRIAL, enforced: false } }) });
    await screen.findAllByRole('link', { name: 'Painel' });
    expect(screen.queryByText(/Teste do Pro/)).not.toBeInTheDocument();
  });

  it('bloqueada: a tela some com o app e mostra a data, os dias e as três saídas', async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:fake'), revokeObjectURL: vi.fn() });
    const api = fakeApi({ 'GET /me/subscription': BLOCKED, 'GET /me/export': new Blob(['{}'], { type: 'application/json' }) });
    renderApp(<AppShell />, { path: '/*', api });
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
    expect(screen.getByText('Seus dados ficam guardados até 31/12 (faltam 12 dias).')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Principal' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Escolher plano' })).toHaveAttribute('href', '/planos');

    await userEvent.click(screen.getByRole('button', { name: 'Baixar meus dados' }));
    expect(api.download).toHaveBeenCalledWith('/me/export');

    await userEvent.click(screen.getByRole('button', { name: 'Excluir minha conta' }));
    expect(await screen.findByRole('dialog', { name: 'Excluir sua conta' })).toBeInTheDocument();
  });

  it('a assinatura buscada de novo (depois de um 402) troca para a tela de bloqueio sem recarregar', async () => {
    let state: SubscriptionDTO = PRO_SUBSCRIPTION;
    const { queryClient } = renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': () => state }) });
    await screen.findAllByRole('link', { name: 'Painel' });
    state = BLOCKED;
    await queryClient.invalidateQueries({ queryKey: ['subscription'] });
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
  });

  it('E-004: bloqueada, nenhuma consulta do app sai antes da tela de bloqueio (só a da assinatura)', async () => {
    const api = fakeApi({ 'GET /me/subscription': BLOCKED });
    renderApp(
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<DashboardPage />} />
        </Route>
      </Routes>,
      { api },
    );
    expect(await screen.findByRole('heading', { name: 'Sua assinatura terminou' })).toBeInTheDocument();
    expect(api.get.mock.calls.map(([path]) => path)).toEqual(['/me/subscription']);
  });

  it('data no fuso de São Paulo', () => {
    expect(formatDayMonth('2027-01-01T02:00:00.000Z')).toBe('31/12');
  });
});
