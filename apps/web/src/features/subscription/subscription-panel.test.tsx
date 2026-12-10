import type { SubscriptionDTO } from '@fincontrol/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { SubscriptionPanel } from './subscription-panel';

const brick = vi.hoisted(() => ({ props: null as null | { customization?: unknown } }));
vi.mock('@mercadopago/sdk-react', () => ({
  initMercadoPago: vi.fn(),
  CardPayment: (props: { customization?: unknown }) => {
    brick.props = props;
    return <p>formulário do cartão</p>;
  },
}));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const BILLING = {
  available: true,
  paymentMethod: 'card' as const,
  paidPlan: 'pro' as const,
  currentPeriodEnd: '2026-12-11T15:00:00.000Z',
  cardLast4: '4242',
  pendingPlan: null,
  pendingCycle: null,
  canceledAt: null,
  pixRenewalDue: false,
  paidPixOrderId: null,
  yearlyUpgrade: null,
  upgradePayment: null,
};
const ACTIVE: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'active', plan: 'pro', billingCycle: 'monthly', enforced: true, billing: BILLING };

describe('Perfil → Assinatura (sub-projeto 25, M8)', () => {
  it('Essencial anual: oferece o Pro anual pagando só a diferença, com a conta explicada (sub-projeto 26, U8)', async () => {
    const essentialYearly: SubscriptionDTO = {
      ...ACTIVE,
      plan: 'essential',
      billingCycle: 'yearly',
      billing: {
        ...BILLING,
        paidPlan: 'essential',
        currentPeriodEnd: '2027-06-08T15:00:00.000Z',
        yearlyUpgrade: { amountCents: 4488, daysLeft: 182, periodEnd: '2027-06-08T15:00:00.000Z' },
      },
    };
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': essentialYearly }) });
    expect(await screen.findByText(/Você paga só a diferença dos 182 dias que faltam/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Mudar para o Pro por R\$\s44,88 agora$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Mudar para o Pro anual' });
    expect(await within(dialog).findByRole('tab', { name: 'Pix' })).toBeInTheDocument();
  });

  it('upgrade pago no Pix: a janela só fecha depois do aviso de sucesso, mesmo com o resumo sem a cotação (CodeRabbit PR #50, 7)', async () => {
    const success = vi.spyOn(toast, 'success');
    const quote = { amountCents: 4488, daysLeft: 182, periodEnd: '2027-06-08T15:00:00.000Z' };
    const essentialYearly: SubscriptionDTO = {
      ...ACTIVE,
      plan: 'essential',
      billingCycle: 'yearly',
      billing: { ...BILLING, paidPlan: 'essential', currentPeriodEnd: quote.periodEnd, yearlyUpgrade: quote },
    };
    const nowPro: SubscriptionDTO = { ...essentialYearly, plan: 'pro', billing: { ...essentialYearly.billing!, paidPlan: 'pro', yearlyUpgrade: null } };
    let paid = false;
    const getSub = vi.fn(() => (paid ? nowPro : essentialYearly));
    const upgrade = vi.fn(() => ({ orderId: 'ORD-UP', qrCode: '00020126up', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': upgrade }) });
      await userEvent.click(await screen.findByRole('button', { name: /Mudar para o Pro por/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Mudar para o Pro anual' });
      await userEvent.click(await within(dialog).findByRole('tab', { name: 'Pix' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toBeInTheDocument();
      paid = true;
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(success).toHaveBeenCalledWith('Pagamento recebido. O Pro já está liberado.'));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    } finally {
      vi.useRealTimers();
      success.mockRestore();
    }
  });

  it('pagamento da diferença retido (held): mostra o aviso mesmo sem cotação de upgrade (CodeRabbit PR #50, 2a rodada, 5)', async () => {
    const detail = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
    const held: SubscriptionDTO = {
      ...ACTIVE,
      plan: 'essential',
      billingCycle: 'yearly',
      billing: { ...BILLING, paidPlan: 'essential', yearlyUpgrade: null, upgradePayment: { method: 'pix', status: 'held', detail, attemptId: 'ORD-UP', resumable: false } },
    };
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': held }) });
    expect(await screen.findByRole('alert')).toHaveTextContent(detail);
    expect(screen.queryByRole('button', { name: /Mudar para o Pro por/ })).not.toBeInTheDocument();
  });

  it('sem cotação (Pro, mensal ou teste), não oferece o upgrade com a diferença', async () => {
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE }) });
    expect(await screen.findByText('Pro mensal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mudar para o Pro por/ })).not.toBeInTheDocument();
  });

  describe('a data da próxima cobrança leva o ano quando precisa (QA SP26, mesma regra do E-008)', () => {
    const at = (iso: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
    afterEach(() => vi.useRealTimers());

    it('no anual, sempre com o ano', async () => {
      at('2026-12-09T12:00:00.000Z');
      const yearly = { ...ACTIVE, billingCycle: 'yearly' as const, billing: { ...BILLING, currentPeriodEnd: '2027-06-08T15:00:00.000Z' } };
      renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': yearly }) });
      expect(await screen.findByText('Próxima cobrança em 08/06/2027.')).toBeInTheDocument();
    });

    it('no mensal, com o ano quando a data cai no ano seguinte', async () => {
      at('2026-12-20T12:00:00.000Z');
      const monthly = { ...ACTIVE, billing: { ...BILLING, currentPeriodEnd: '2027-01-10T15:00:00.000Z' } };
      renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': monthly }) });
      expect(await screen.findByText('Próxima cobrança em 10/01/2027.')).toBeInTheDocument();
    });

    it('no mensal, no mesmo ano, só o dia e o mês', async () => {
      at('2026-12-01T12:00:00.000Z');
      renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE }) });
      expect(await screen.findByText('Próxima cobrança em 11/12.')).toBeInTheDocument();
    });
  });

  it('mostra plano, próxima cobrança e o final do cartão', async () => {
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE }) });
    expect(await screen.findByText('Pro mensal')).toBeInTheDocument();
    expect(screen.getByText(/Próxima cobrança em 11\/12/)).toBeInTheDocument();
    expect(screen.getByText(/final 4242/)).toBeInTheDocument();
  });

  it('cancelar pede confirmação e mostra até quando o acesso vale', async () => {
    const cancel = vi.fn(() => ({ ...ACTIVE, billing: { ...BILLING, canceledAt: '2026-11-11T15:00:00.000Z' } }));
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE, 'POST /billing/cancel': cancel }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }));
    expect(cancel).toHaveBeenCalled();
    expect(await screen.findByText(/Assinatura cancelada. Seu acesso vai até 11\/12/)).toBeInTheDocument();
  });

  it('trocar o cartão: o botão do formulário diz "Salvar cartão", não "Pagar"', async () => {
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': ACTIVE }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Trocar cartão' }));
    expect(await screen.findByText('formulário do cartão')).toBeInTheDocument();
    expect(brick.props?.customization).toMatchObject({ visual: { texts: { formTitle: 'Cartão de crédito', formSubmit: 'Salvar cartão' } } });
  });

  it('teste cancelado: some o "Teste até", e o acesso vai até o fim do teste (E-009)', async () => {
    const trialCanceled: SubscriptionDTO = {
      ...ACTIVE,
      status: 'trial',
      trialEndsAt: '2026-12-10T15:00:00.000Z',
      trialDaysLeft: 2,
      billing: { ...BILLING, currentPeriodEnd: null, canceledAt: '2026-12-08T15:00:00.000Z' },
    };
    renderApp(<SubscriptionPanel />, { api: fakeApi({ 'GET /me/subscription': trialCanceled }) });
    expect(await screen.findByText('Assinatura cancelada. Seu acesso vai até 10/12.')).toBeInTheDocument();
    expect(screen.queryByText(/Teste até/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar assinatura' })).not.toBeInTheDocument();
  });

  it('ativo cancelado: o acesso vai até o fim do período pago, sem a próxima cobrança (E-009)', async () => {
    renderApp(<SubscriptionPanel />, {
      api: fakeApi({ 'GET /me/subscription': { ...ACTIVE, billing: { ...BILLING, canceledAt: '2026-12-08T15:00:00.000Z' } } }),
    });
    expect(await screen.findByText('Assinatura cancelada. Seu acesso vai até 11/12.')).toBeInTheDocument();
    expect(screen.queryByText(/Próxima cobrança/)).not.toBeInTheDocument();
  });

  it('Pix anual: vencimento e o botão de pagar o próximo ano', async () => {
    renderApp(<SubscriptionPanel />, {
      api: fakeApi({
        'GET /me/subscription': { ...ACTIVE, billingCycle: 'yearly', billing: { ...BILLING, paymentMethod: 'pix', cardLast4: null, pixRenewalDue: true } },
      }),
    });
    expect(await screen.findByText('Pago no Pix. Vence em 11/12/2026.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pagar o próximo ano' })).toHaveAttribute('href', '/planos');
  });

  it('Pix anual longe do fim: a data com o ano e sem o "Pagar o próximo ano" (M4, E-008)', async () => {
    renderApp(<SubscriptionPanel />, {
      api: fakeApi({
        'GET /me/subscription': {
          ...ACTIVE,
          billingCycle: 'yearly',
          billing: { ...BILLING, paymentMethod: 'pix', cardLast4: null, currentPeriodEnd: '2027-12-03T15:00:00.000Z', pixRenewalDue: false },
        },
      }),
    });
    expect(await screen.findByText('Pago no Pix. Vence em 03/12/2027.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pagar o próximo ano' })).not.toBeInTheDocument();
  });

  it('faixa do Pix no app a 7 dias do fim (M4)', async () => {
    renderApp(<AppShell />, {
      path: '/*',
      api: fakeApi({ 'GET /me/subscription': { ...ACTIVE, billingCycle: 'yearly', billing: { ...BILLING, paymentMethod: 'pix', pixRenewalDue: true } } }),
    });
    expect(await screen.findByText(/Seu plano anual vence em 11\/12/)).toBeInTheDocument();
  });
});
