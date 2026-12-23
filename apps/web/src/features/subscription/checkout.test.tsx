import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { ApiError } from '../../lib/api-client';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { PixCharge } from './pix-charge';
import PlansPage from './plans-page';

// O Brick de verdade carrega um script do Mercado Pago; aqui, um botão que devolve um token como ele devolveria.
const brick = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('@mercadopago/sdk-react', () => ({
  initMercadoPago: vi.fn(),
  CardPayment: (props: { onSubmit: (f: { token: string }, a: { lastFourDigits: string }) => Promise<void> }) => {
    brick.props = props;
    return (
      <button type="button" onClick={() => void props.onSubmit({ token: 'tok_teste' }, { lastFourDigits: '4242' }).catch(() => undefined)}>
        Pagar com o cartão de teste
      </button>
    );
  },
}));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const BILLING = {
  available: true,
  paymentMethod: null,
  paidPlan: null,
  currentPeriodEnd: null,
  cardLast4: null,
  pendingPlan: null,
  pendingCycle: null,
  canceledAt: null,
  pixRenewalDue: false,
  paidPixOrderId: null,
  yearlyUpgrade: null,
  upgradePayment: null,
};
const INCOMPLETE: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'incomplete',
  plan: 'blocked',
  enforced: true,
  deleteAt: '2026-12-11T15:00:00.000Z',
  daysUntilDelete: 30,
  billing: BILLING,
};
const TRIAL: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'trial',
  plan: 'pro',
  enforced: true,
  trialEndsAt: '2026-11-18T15:00:00.000Z',
  trialDaysLeft: 7,
  billing: { ...BILLING, paymentMethod: 'card', paidPlan: 'pro', cardLast4: '4242' },
};
/** Sub-projeto 26: Essencial anual ativo no cartão, com a cotação do upgrade para o Pro anual. */
const ESSENTIAL_YEARLY: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'active',
  plan: 'essential',
  billingCycle: 'yearly',
  enforced: true,
  billing: {
    ...BILLING,
    paymentMethod: 'card',
    paidPlan: 'essential',
    cardLast4: '4242',
    currentPeriodEnd: '2027-06-08T15:00:00.000Z',
    yearlyUpgrade: { amountCents: 4488, daysLeft: 182, periodEnd: '2027-06-08T15:00:00.000Z' },
  },
};

describe('Escolha seu plano (sub-projeto 25)', () => {
  it('o seletor começa no ciclo atual da pessoa quando o resumo chega, e não desfaz a escolha dela depois', async () => {
    let calls = 0;
    const getSub = vi.fn(() => {
      calls += 1;
      return ESSENTIAL_YEARLY;
    });
    const { queryClient } = renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': getSub }) });
    const yearly = () => screen.getByRole('radio', { name: 'Anual' });
    await waitFor(() => expect(yearly()).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByRole('button', { name: /Mudar para o Pro por/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Mensal' }));
    await queryClient.refetchQueries();
    await waitFor(() => expect(calls).toBeGreaterThan(1));
    expect(screen.getByRole('radio', { name: 'Mensal' })).toHaveAttribute('aria-checked', 'true');
  });

  it('Essencial anual: o Pro anual oferece pagar só a diferença, com a conta explicada (sub-projeto 26, U8)', async () => {
    renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY }) });
    await userEvent.click(await screen.findByRole('radio', { name: 'Anual' }));
    const pro = screen.getByRole('listitem', { name: 'Pro' });
    expect(within(pro).getByText(/Você paga só a diferença dos 182 dias que faltam/)).toBeInTheDocument();
    await userEvent.click(within(pro).getByRole('button', { name: /^Mudar para o Pro por R\$\s44,88 agora$/ }));
    const payment = screen.getByRole('region', { name: 'Pagamento da diferença' });
    expect(await within(payment).findByRole('tab', { name: 'Pix' })).toBeInTheDocument();
  });

  it('upgrade pago no Pix: mesmo com o resumo sem a cotação, avisa o sucesso e leva ao Perfil (CodeRabbit PR #50, 6)', async () => {
    const success = vi.spyOn(toast, 'success');
    let paid = false;
    const nowPro: SubscriptionDTO = { ...ESSENTIAL_YEARLY, plan: 'pro', billing: { ...ESSENTIAL_YEARLY.billing!, paidPlan: 'pro', yearlyUpgrade: null } };
    const getSub = vi.fn(() => (paid ? nowPro : ESSENTIAL_YEARLY));
    const upgrade = vi.fn(() => ({ orderId: 'ORD-UP', qrCode: '00020126up', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<PlansPage />, {
        api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': upgrade }),
        extraRoutes: { '/perfil': <p>Perfil</p> },
      });
      await userEvent.click(await screen.findByRole('button', { name: /Mudar para o Pro por/ }));
      const payment = screen.getByRole('region', { name: 'Pagamento da diferença' });
      await userEvent.click(await within(payment).findByRole('tab', { name: 'Pix' }));
      await userEvent.click(within(payment).getByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toBeInTheDocument();
      paid = true;
      await vi.advanceTimersByTimeAsync(5_100);
      expect(await screen.findByText('Perfil')).toBeInTheDocument();
      expect(success).toHaveBeenCalledWith('Pagamento recebido. O Pro já está liberado.');
    } finally {
      vi.useRealTimers();
      success.mockRestore();
    }
  });

  it('Essencial anual: o Pro mensal fica para a renovação, e a mensagem diz isso (sub-projeto 26, U7)', async () => {
    const success = vi.spyOn(toast, 'success');
    const change = vi.fn(() => ({ ...ESSENTIAL_YEARLY, billing: { ...ESSENTIAL_YEARLY.billing!, pendingPlan: 'pro' as const, pendingCycle: 'monthly' as const } }));
    renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/change': change }) });
    // O seletor abre no ciclo atual (Anual); o Pro mensal é escolhido trocando para Mensal.
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Anual' })).toHaveAttribute('aria-checked', 'true'));
    await userEvent.click(screen.getByRole('radio', { name: 'Mensal' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mudar para o Pro' }));
    await waitFor(() => expect(success).toHaveBeenCalledWith('Pronto: a mudança entra na próxima renovação.'));
    success.mockRestore();
  });

  it('o formulário do cartão aceita só crédito, à vista, e o título diz isso', async () => {
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Escolher Pro' }));
    await screen.findByRole('button', { name: 'Pagar com o cartão de teste' });
    expect(brick.props?.customization).toEqual({
      paymentMethods: { minInstallments: 1, maxInstallments: 1, types: { excluded: ['debit_card', 'prepaid_card'] } },
      visual: { texts: { formTitle: 'Cartão de crédito' } },
    });
  });

  it('quem já assina vê "Seu plano" desabilitado no plano atual e "Mudar para" nos outros (QA, obs. d)', async () => {
    renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': { ...TRIAL, billingCycle: 'monthly' } }) });
    expect(await screen.findByRole('button', { name: 'Seu plano' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mudar para o Essencial' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Mudar para o Pro' })).not.toBeInTheDocument();
    // O mesmo plano no outro ciclo é uma mudança (agendada para a renovação, M7).
    await userEvent.click(screen.getByRole('radio', { name: 'Anual' }));
    expect(screen.getByRole('button', { name: 'Mudar para o Pro' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Seu plano' })).not.toBeInTheDocument();
  });

  it('com troca agendada, o plano atual oferece "Manter meu plano atual", que desfaz o agendamento (CodeRabbit 12)', async () => {
    const scheduled: SubscriptionDTO = {
      ...TRIAL,
      status: 'active',
      billingCycle: 'monthly',
      trialEndsAt: null,
      trialDaysLeft: null,
      billing: { ...TRIAL.billing!, pendingPlan: 'essential' },
    };
    const change = vi.fn(() => ({ ...scheduled, billing: { ...scheduled.billing!, pendingPlan: null } }));
    renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': scheduled, 'POST /billing/change': change }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Manter meu plano atual' }));
    await waitFor(() => expect(change).toHaveBeenCalled());
    expect(JSON.stringify(change.mock.calls[0])).toContain('"plan":"pro","cycle":"monthly"');
    // Sem o agendamento, o card volta a ser "Seu plano".
    expect(await screen.findByRole('button', { name: 'Seu plano' })).toBeDisabled();
  });

  it('no teste grátis a troca de plano é na hora, e a mensagem diz isso (CodeRabbit)', async () => {
    const success = vi.spyOn(toast, 'success');
    const trial: SubscriptionDTO = { ...TRIAL, billingCycle: 'monthly' };
    const change = vi.fn(() => ({ ...trial, billing: { ...trial.billing!, paidPlan: 'essential' as const } }));
    renderApp(<PlansPage />, { api: fakeApi({ 'GET /me/subscription': trial, 'POST /billing/change': change }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Mudar para o Essencial' }));
    await waitFor(() => expect(success).toHaveBeenCalledWith('Pronto: o plano já mudou.'));
    success.mockRestore();
  });

  it('conta aguardando pagamento vê só a escolha do plano, no lugar do app (M5)', async () => {
    renderApp(<AppShell />, { path: '/*', api: fakeApi({ 'GET /me/subscription': INCOMPLETE }) });
    expect(await screen.findByRole('heading', { name: /Escolha seu plano/ })).toBeInTheDocument();
    expect(screen.getByText(/7 dias do Pro grátis/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Principal' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sair' })).toBeInTheDocument();
  });

  it('cartão: manda o token e o final (critério 1)', async () => {
    const subscribe = vi.fn(() => TRIAL);
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/subscribe': subscribe }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Pagar com o cartão de teste' }));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    expect(JSON.stringify(subscribe.mock.calls[0])).toContain('"cardToken":"tok_teste"');
    expect(JSON.stringify(subscribe.mock.calls[0])).toContain('"cardLast4":"4242"');
  });

  it('cartão recusado: a mensagem da API aparece', async () => {
    const refused = () => {
      throw new ApiError(422, 'Regra de negócio violada', 'Cartão recusado. Confira os dados ou use outro cartão.');
    };
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/subscribe': refused }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Pagar com o cartão de teste' }));
    expect(await screen.findByText('Cartão recusado. Confira os dados ou use outro cartão.')).toBeInTheDocument();
  });

  it('Pix só no anual: QR code e "copia e cola", esperando o aviso (M4)', async () => {
    const pix = vi.fn(() => ({ orderId: 'ORD1', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': INCOMPLETE, 'POST /billing/pix': pix }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Essencial/ }));
    expect(screen.queryByRole('tab', { name: 'Pix' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Anual' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Pix' }));
    await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
    expect(JSON.stringify(pix.mock.calls[0])).toContain('"plan":"essential"');
    expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getByDisplayValue('00020126pix')).toBeInTheDocument();
    expect(screen.getByText(/Esperando o pagamento/)).toBeInTheDocument();
  });

  it.each([
    ['approved', /Bem-vindo ao FinControl/],
    ['pending', /não precisa pagar de novo/],
  ])('Pix anual já pago ao gerar (%s): sem QR nem erro, busca a assinatura de novo e termina', async (status, message) => {
    const success = vi.spyOn(toast, 'success');
    const onPaid = vi.fn();
    const getSub = vi.fn(() => INCOMPLETE);
    renderApp(<PixCharge plan="pro" onPaid={onPaid} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/pix': () => ({ status, attemptId: 'ORD1' }) }) });
    await waitFor(() => expect(getSub).toHaveBeenCalled());
    const before = getSub.mock.calls.length;
    await userEvent.click(await screen.findByRole('button', { name: 'Gerar QR code do Pix' }));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(getSub.mock.calls.length).toBeGreaterThan(before);
    expect(success).toHaveBeenCalledWith(expect.stringMatching(message));
    expect(screen.queryByRole('img', { name: 'QR code do Pix' })).not.toBeInTheDocument();
    success.mockRestore();
  });

  it('renovação no Pix: o ano já pago não conta como pagamento deste QR code (CodeRabbit 11)', async () => {
    const paidYear: SubscriptionDTO = {
      ...PRO_SUBSCRIPTION,
      status: 'active',
      plan: 'pro',
      billingCycle: 'yearly',
      enforced: true,
      billing: {
        ...BILLING,
        paymentMethod: 'pix',
        paidPlan: 'pro',
        currentPeriodEnd: '2026-12-12T15:00:00.000Z',
        pixRenewalDue: true,
        paidPixOrderId: 'ORD-ANTIGA',
      },
    };
    const onPaid = vi.fn();
    const pix = vi.fn(() => ({ orderId: 'ORD2', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    renderApp(<PixCharge plan="pro" onPaid={onPaid} />, { api: fakeApi({ 'GET /me/subscription': paidYear, 'POST /billing/pix': pix }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Gerar QR code do Pix' }));
    expect(await screen.findByText(/Esperando o pagamento/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('renovação antecipada Pro → Essencial no Pix: confirma pela order paga, mesmo com o Pro até o fim do período (CodeRabbit 2a rodada)', async () => {
    const paidPro: SubscriptionDTO = {
      ...PRO_SUBSCRIPTION,
      status: 'active',
      plan: 'pro',
      billingCycle: 'yearly',
      enforced: true,
      billing: { ...BILLING, paymentMethod: 'pix', paidPlan: 'pro', currentPeriodEnd: '2026-12-12T15:00:00.000Z', pixRenewalDue: true, paidPixOrderId: 'ORD-ANTIGA' },
    };
    let paid = false;
    // Depois do aviso, a order nova está aplicada; o plano pago continua Pro até o fim do período (a rotina troca depois).
    const getSub = vi.fn(() => (paid ? { ...paidPro, billing: { ...paidPro.billing!, paidPixOrderId: 'ORD3', pendingPlan: 'essential' as const } } : paidPro));
    const pix = vi.fn(() => ({ orderId: 'ORD3', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    const onPaid = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<PixCharge plan="essential" onPaid={onPaid} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/pix': pix }) });
      await userEvent.click(await screen.findByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(await screen.findByText(/Esperando o pagamento/)).toBeInTheDocument();
      expect(onPaid).not.toHaveBeenCalled();
      paid = true;
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('sem o Mercado Pago na API: aviso de pagamento indisponível', async () => {
    renderApp(<PlansPage fullScreen />, { api: fakeApi({ 'GET /me/subscription': { ...INCOMPLETE, billing: { ...BILLING, available: false } } }) });
    await userEvent.click(await screen.findByRole('button', { name: /Escolher Pro/ }));
    expect(screen.getByText(/pagamento está indisponível agora/)).toBeInTheDocument();
  });
});
