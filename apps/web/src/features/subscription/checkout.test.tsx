import type { SubscriptionDTO } from '@fincontrol/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router';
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

const Where = () => <p data-testid="caminho">{useLocation().pathname}</p>;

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

  describe('Pix anual já pago ao gerar: sem QR', () => {
    const ACTIVE: SubscriptionDTO = { ...INCOMPLETE, status: 'active', plan: 'pro', billing: { ...BILLING, paymentMethod: 'pix', paidPlan: 'pro', paidPixOrderId: 'ORD1' } };
    const HELD = 'Recebemos o pagamento, mas não foi possível liberar o plano agora. Vamos acertar e avisar você.';
    const generate = { name: 'Gerar QR code do Pix' };
    const again = { name: 'Conferir de novo' };
    let success = vi.spyOn(toast, 'success');
    beforeEach(() => {
      success = vi.spyOn(toast, 'success').mockClear();
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      success.mockRestore();
      vi.useRealTimers();
    });

    /** Escolhe o Pro anual no Pix e pede o QR; a assinatura responde `state.sub`. */
    async function pay(answer: unknown, ui = <PlansPage fullScreen />, route = '/') {
      const state = { sub: INCOMPLETE };
      const getSub = vi.fn(() => state.sub);
      const pix = vi.fn(() => (typeof answer === 'function' ? (answer as (s: typeof state) => unknown)(state) : answer));
      renderApp(ui, { route, api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/pix': pix }) });
      await userEvent.click(await screen.findByRole('radio', { name: 'Anual' }));
      await userEvent.click(screen.getByRole('button', { name: /Escolher Pro/ }));
      await userEvent.click(screen.getByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', generate));
      return { state, getSub, pix };
    }

    const expectLocked = () => {
      for (const name of ['Cartão', 'Pix']) expect(screen.getByRole('tab', { name })).toBeDisabled();
      for (const name of ['Mensal', 'Anual']) expect(screen.getByRole('radio', { name })).toBeDisabled();
      for (const name of [/Escolher Pro/, /Escolher Essencial/]) expect(screen.getByRole('button', { name })).toBeDisabled();
      expect(screen.queryByRole('button', generate)).not.toBeInTheDocument();
      expect(screen.queryByRole('img', { name: 'QR code do Pix' })).not.toBeInTheDocument();
    };

    it('approved: busca a assinatura de novo e termina', async () => {
      const onPaid = vi.fn();
      const getSub = vi.fn(() => INCOMPLETE);
      renderApp(<PixCharge plan="pro" onPaid={onPaid} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/pix': { status: 'approved', attemptId: 'ORD1' } }) });
      await waitFor(() => expect(getSub).toHaveBeenCalled());
      const before = getSub.mock.calls.length;
      await userEvent.click(await screen.findByRole('button', generate));
      await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
      expect(getSub.mock.calls.length).toBeGreaterThan(before);
      expect(success).toHaveBeenCalledWith(expect.stringMatching(/Bem-vindo ao FinControl/));
    });

    it('pending: fica o aviso, com tudo travado, e termina sozinho quando esta order é aplicada', async () => {
      const { state, pix } = await pay({ status: 'pending', attemptId: 'ORD1' });
      expect(await screen.findByText(/não precisa pagar de novo/)).toBeInTheDocument();
      expectLocked();
      // Um Pix antigo não conta.
      state.sub = { ...INCOMPLETE, billing: { ...BILLING, paidPixOrderId: 'ORD-ANTIGA' } };
      await act(() => vi.advanceTimersByTimeAsync(5_100));
      expect(success).not.toHaveBeenCalled();
      state.sub = ACTIVE;
      await act(() => vi.advanceTimersByTimeAsync(5_100));
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      expect(success).toHaveBeenCalledWith(expect.stringMatching(/Bem-vindo ao FinControl/));
      expect(pix).toHaveBeenCalledTimes(1);
    });

    it('pending por mais de 5 minutos: para de consultar e oferece "Conferir de novo", sem outro QR', async () => {
      const { state, getSub, pix } = await pay({ status: 'pending', attemptId: 'ORD1' });
      await screen.findByText(/não precisa pagar de novo/);
      expect(screen.queryByRole('button', again)).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 100));
      expect(screen.getByRole('button', again)).toBeInTheDocument();
      expect(screen.getByText(/plano ainda não foi liberado/)).toBeInTheDocument();
      expectLocked();
      const stopped = getSub.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(getSub.mock.calls.length).toBe(stopped);
      state.sub = ACTIVE;
      await userEvent.click(screen.getByRole('button', again));
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      expect(pix).toHaveBeenCalledTimes(1);
    });

    it('held: o aviso da API, nunca como sucesso, com tudo travado e sem ficar consultando', async () => {
      const { getSub } = await pay({ status: 'held', attemptId: 'ORD1', detail: HELD });
      expect(await screen.findByRole('alert')).toHaveTextContent(HELD);
      expectLocked();
      const calls = getSub.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(getSub.mock.calls.length).toBe(calls);
      expect(success).not.toHaveBeenCalled();
    });

    it('enquanto o QR é gerado, nada troca; com o QR na tela, a pessoa ainda pode ir para o cartão', async () => {
      let answer = (_: unknown) => {};
      await pay(() => new Promise((resolve) => (answer = resolve)));
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Cartão' })).toBeDisabled());
      expect(screen.getByRole('radio', { name: 'Mensal' })).toBeDisabled();
      await act(async () => answer({ orderId: 'ORD1', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
      expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Cartão' })).toBeEnabled());
      expect(screen.getByRole('radio', { name: 'Mensal' })).toBeEnabled();
    });

    it.each([
      ['a API já responde approved', (s: { sub: SubscriptionDTO }) => ((s.sub = ACTIVE), { status: 'approved', attemptId: 'ORD1' })],
      ['o pagamento do QR chega na consulta', { orderId: 'ORD1', qrCode: '00020126pix', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }],
    ])('conta nova, e o app abre assim que o plano chega (%s): as boas-vindas aparecem uma vez, e a pessoa vai para o início', async (_name, answer) => {
      const paying = pay(
        answer,
        <>
          <AppShell />
          <Where />
        </>,
        '/planos',
      );
      // Antes do primeiro clique: com `approved`, a ida para o início pode chegar assim que o Pix é pedido.
      expect(screen.getByTestId('caminho').textContent).toBe('/planos');
      const { state } = await paying;
      state.sub = ACTIVE;
      await act(() => vi.advanceTimersByTimeAsync(5_100));
      expect((await screen.findAllByRole('navigation', { name: 'Principal' })).length).toBeGreaterThan(0);
      expect(success).toHaveBeenCalledTimes(1);
      expect(success).toHaveBeenCalledWith(expect.stringMatching(/Bem-vindo ao FinControl/));
      expect(screen.getByTestId('caminho').textContent).toBe('/');
    });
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
