import type { SubscriptionDTO } from '@fincontrol/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../app/app-shell';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import PlansPage from './plans-page';
import { SubscriptionPanel } from './subscription-panel';

vi.mock('@mercadopago/sdk-react', () => ({
  initMercadoPago: vi.fn(),
  CardPayment: (props: { onSubmit: (f: { token: string }, a: { lastFourDigits: string }) => Promise<void> }) => (
    <button type="button" onClick={() => void props.onSubmit({ token: 'tok_teste' }, { lastFourDigits: '4242' }).catch(() => undefined)}>
      Pagar com o cartão de teste
    </button>
  ),
}));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const BILLING = {
  available: true, paymentMethod: 'card' as const, paidPlan: 'pro' as const, currentPeriodEnd: '2026-12-11T15:00:00.000Z', cardLast4: '4242', pendingPlan: null,
  pendingCycle: null, canceledAt: null, pixRenewalDue: false, paidPixOrderId: null, yearlyUpgrade: null, upgradePayment: null,
};
const ACTIVE: SubscriptionDTO = { ...PRO_SUBSCRIPTION, status: 'active', plan: 'pro', billingCycle: 'monthly', enforced: true, billing: BILLING };
const CANCELED: SubscriptionDTO = { ...ACTIVE, billing: { ...BILLING, canceledAt: '2026-12-01T15:00:00.000Z' } };
const INCOMPLETE: SubscriptionDTO = { ...ACTIVE, status: 'incomplete', plan: 'blocked', billing: { ...BILLING, paymentMethod: null, paidPlan: null, currentPeriodEnd: null, cardLast4: null } };
const BLOCKED: SubscriptionDTO = { ...INCOMPLETE, status: 'expired' };
const UPGRADE: SubscriptionDTO = {
  ...ACTIVE, plan: 'essential', billingCycle: 'yearly',
  billing: { ...BILLING, paidPlan: 'essential', yearlyUpgrade: { amountCents: 4488, daysLeft: 182, periodEnd: '2027-06-08T15:00:00.000Z' } },
};

/** A API: a assinatura vale `now` até `offline` virar verdadeiro; a cobrança responde quando o teste manda. */
function billingApi(route: string, initial: SubscriptionDTO) {
  const state = { now: initial, offline: false, answer: (_: SubscriptionDTO) => {} };
  const api = fakeApi({
    'GET /me/subscription': () => (state.offline ? new Error('sem conexão') : state.now),
    [`POST ${route}`]: () => new Promise<SubscriptionDTO>((resolve) => (state.answer = resolve)),
    'GET /': () => new Promise(() => {}),
  });
  return { api, state };
}
type Client = ReturnType<typeof renderApp>['queryClient'];
const consult = (client: Client) => act(() => client.invalidateQueries({ queryKey: ['subscription'] }));

/** Uma consulta pedida depois responde antes da cobrança, e a busca seguinte falha. */
async function supersededThenOffline(client: Client, { api, state }: ReturnType<typeof billingApi>, answer: SubscriptionDTO) {
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 10));
  await consult(client);
  state.offline = true;
  await act(async () => state.answer(answer));
}

const RETRY = { name: 'Atualizar assinatura' };

describe('assinatura que não pôde ser atualizada (CodeRabbit, PR #53)', () => {
  it('Perfil: cobrança superada e busca com falha: avisa, e tentar de novo só consulta, sem repetir a cobrança', async () => {
    const fake = billingApi('/billing/cancel', ACTIVE);
    const { queryClient } = renderApp(<SubscriptionPanel />, { api: fake.api });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sim, cancelar' }));
    await supersededThenOffline(queryClient, fake, CANCELED);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Não foi possível atualizar a sua assinatura/);

    // Falhou de novo: o aviso continua.
    await userEvent.click(screen.getByRole('button', RETRY));
    await waitFor(() => expect(screen.getByRole('button', RETRY)).toBeEnabled());
    fake.state.offline = false;
    fake.state.now = CANCELED;
    await userEvent.click(screen.getByRole('button', RETRY));
    expect(await screen.findByText(/Assinatura cancelada\. Seu acesso vai até/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fake.api.post).toHaveBeenCalledTimes(1);
  });

  it('assinou, mas a busca falhou: a tela de planos fecha o pagamento e não deixa pagar de novo antes de atualizar', async () => {
    const fake = billingApi('/billing/subscribe', INCOMPLETE);
    const { queryClient } = renderApp(<PlansPage fullScreen />, { api: fake.api });
    await userEvent.click(await screen.findByRole('button', { name: 'Escolher Pro' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
    await supersededThenOffline(queryClient, fake, ACTIVE);
    expect(await screen.findByRole('button', RETRY)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Pagamento' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Escolher Pro' })).toBeDisabled();

    fake.state.offline = false;
    await userEvent.click(screen.getByRole('button', RETRY));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Escolher Pro' })).toBeEnabled());
    expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument();
    expect(fake.api.post).toHaveBeenCalledTimes(1);
  });

  it('Perfil: com a assinatura desatualizada, o upgrade pago fica desabilitado até atualizar', async () => {
    const { api, state } = billingApi('/billing/upgrade', UPGRADE);
    const { queryClient } = renderApp(<SubscriptionPanel />, { api });
    const pay = await screen.findByRole('button', { name: /^Mudar para o Pro por/ });
    state.offline = true;
    await consult(queryClient);
    await waitFor(() => expect(pay).toBeDisabled());
    state.offline = false;
    await userEvent.click(await screen.findByRole('button', RETRY));
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it('pagou pela tela de bloqueio e a busca falhou: o aviso também aparece ali', async () => {
    const { api, state } = billingApi('/billing/subscribe', BLOCKED);
    const { queryClient } = renderApp(<AppShell />, { api });
    await screen.findByRole('heading', { name: 'Sua assinatura terminou' });
    state.offline = true;
    await consult(queryClient);
    expect(await screen.findByRole('button', RETRY)).toBeInTheDocument();
  });

  it('durante o Pix, uma consulta que falha não derruba o QR code', async () => {
    const api = fakeApi({
      'GET /me/subscription': INCOMPLETE,
      'POST /billing/pix': { orderId: 'o1', qrCode: '000201', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' },
    });
    const { queryClient } = renderApp(<PlansPage />, { api });
    await userEvent.click(await screen.findByRole('radio', { name: 'Anual' }).catch(() => screen.getByRole('button', { name: 'Anual' })));
    await userEvent.click(screen.getByRole('button', { name: 'Escolher Pro' }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
    await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
    await screen.findByRole('img', { name: 'QR code do Pix' });
    api.get.mockRejectedValue(new Error('sem conexão'));
    await consult(queryClient);
    expect(await screen.findByRole('button', RETRY)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QR code do Pix' })).toBeInTheDocument();
  });

  it('troca agendada: dá para manter o plano atual mesmo com a assinatura desatualizada, e as outras trocas continuam travadas', async () => {
    const { api, state } = billingApi('/billing/change', { ...ACTIVE, billing: { ...BILLING, pendingPlan: 'essential' } });
    const { queryClient } = renderApp(<PlansPage />, { api });
    const keep = await screen.findByRole('button', { name: 'Manter meu plano atual' });
    state.offline = true;
    await consult(queryClient);
    await screen.findByRole('button', RETRY);
    expect(screen.getByRole('button', { name: 'Mudar para o Essencial' })).toBeDisabled();
    expect(keep).toBeEnabled();
    await userEvent.click(keep);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/billing/change', { plan: 'pro', cycle: 'monthly' }));
  });

  describe('pagamento já aberto quando a assinatura fica desatualizada', () => {
    const PAY = { name: 'Pagar com o cartão de teste' };
    const PIX = { name: 'Gerar QR code do Pix' };
    const yearly = async () => userEvent.click(await screen.findByRole('radio', { name: 'Anual' }).catch(() => screen.getByRole('button', { name: 'Anual' })));
    const openCheckout = async () => {
      await yearly();
      await userEvent.click(screen.getByRole('button', { name: 'Escolher Pro' }));
    };
    const openUpgrade = async () => userEvent.click(await screen.findByRole('button', { name: /^Mudar para o Pro por/ }));

    const cases = [
      ['assinatura', <PlansPage />, '/billing/subscribe', '/billing/pix', INCOMPLETE, openCheckout],
      ['upgrade, na tela de planos', <PlansPage />, '/billing/upgrade', '/billing/upgrade', UPGRADE, openUpgrade],
      ['upgrade, no Perfil', <SubscriptionPanel />, '/billing/upgrade', '/billing/upgrade', UPGRADE, openUpgrade],
    ] as const;

    it.each(cases)('%s: o cartão não é enviado até atualizar', async (_name, ui, cardRoute, _pixRoute, initial, open) => {
      const { api, state } = billingApi(cardRoute, initial);
      const { queryClient } = renderApp(ui, { api });
      await open();
      const pay = await screen.findByRole('button', PAY);
      state.offline = true;
      await consult(queryClient);
      await screen.findByRole('button', RETRY);
      await userEvent.click(pay);
      expect(await screen.findByText('Atualize a sua assinatura antes de pagar.')).toBeInTheDocument();
      expect(api.post).not.toHaveBeenCalled();
      // O formulário não é recriado (o que a pessoa digitou fica) e volta a valer depois de atualizar.
      expect(screen.getByRole('button', PAY)).toBe(pay);
      state.offline = false;
      await userEvent.click(screen.getByRole('button', RETRY));
      await waitFor(() => expect(screen.queryByRole('button', RETRY)).not.toBeInTheDocument());
      await userEvent.click(pay);
      await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    });

    it.each(cases)('%s: o Pix não é gerado até atualizar', async (_name, ui, _cardRoute, pixRoute, initial, open) => {
      const { api, state } = billingApi(pixRoute, initial);
      const { queryClient } = renderApp(ui, { api });
      await open();
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      expect(screen.getByRole('button', PIX)).toBeEnabled();
      state.offline = true;
      await consult(queryClient);
      await waitFor(() => expect(screen.getByRole('button', PIX)).toBeDisabled());
      state.offline = false;
      await userEvent.click(screen.getByRole('button', RETRY));
      await waitFor(() => expect(screen.getByRole('button', PIX)).toBeEnabled());
    });

    it('QR vencido: não gera outro até atualizar', async () => {
      let offline = false;
      const api = fakeApi({
        'GET /me/subscription': () => (offline ? new Error('sem conexão') : INCOMPLETE),
        'POST /billing/pix': { orderId: 'o1', qrCode: '000201', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2020-01-01T15:30:00.000Z' },
      });
      const { queryClient } = renderApp(<PlansPage />, { api });
      await openCheckout();
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', PIX));
      expect(await screen.findByRole('button', { name: 'Gerar outro' })).toBeEnabled();
      offline = true;
      await consult(queryClient);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Gerar outro' })).toBeDisabled());
    });
  });
});
