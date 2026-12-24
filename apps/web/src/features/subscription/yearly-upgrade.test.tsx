import type { SubscriptionDTO, YearlyUpgradeDTO } from '@fincontrol/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api-client';
import { fakeApi, PRO_SUBSCRIPTION } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { YearlyUpgrade } from './yearly-upgrade';

// O Brick de verdade carrega um script do Mercado Pago; aqui, um botão que devolve o token como ele devolveria.
vi.mock('@mercadopago/sdk-react', () => ({
  initMercadoPago: vi.fn(),
  CardPayment: (props: { onSubmit: (f: unknown, a: unknown) => Promise<void> }) => (
    <button type="button" onClick={() => void props.onSubmit({ token: 'tok_up', payment_method_id: 'visa' }, { lastFourDigits: '4242' }).catch(() => undefined)}>
      Pagar com o cartão de teste
    </button>
  ),
}));
vi.mock('../../lib/mercadopago', () => ({ mpPublicKey: () => 'TEST-chave', ensureMercadoPago: () => true }));

const QUOTE: YearlyUpgradeDTO = { amountCents: 4488, daysLeft: 182, periodEnd: '2027-06-08T15:00:00.000Z' };
const ESSENTIAL_YEARLY: SubscriptionDTO = {
  ...PRO_SUBSCRIPTION,
  status: 'active',
  plan: 'essential',
  billingCycle: 'yearly',
  enforced: true,
  billing: {
    available: true,
    paymentMethod: 'card',
    paidPlan: 'essential',
    currentPeriodEnd: QUOTE.periodEnd,
    cardLast4: '1111',
    pendingPlan: null,
    pendingCycle: null,
    canceledAt: null,
    pixRenewalDue: false,
    paidPixOrderId: null,
    yearlyUpgrade: QUOTE,
    upgradePayment: null,
  },
};
const NOW_PRO: SubscriptionDTO = { ...ESSENTIAL_YEARLY, plan: 'pro', billing: { ...ESSENTIAL_YEARLY.billing!, paidPlan: 'pro', yearlyUpgrade: null } };

describe('upgrade do Essencial anual para o Pro anual (sub-projeto 26, U8)', () => {
  it('explica a conta: só a diferença dos dias que faltam, e o vencimento continua o mesmo', async () => {
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY }) });
    expect(await screen.findByText(/Você paga só a diferença dos 182 dias que faltam/)).toHaveTextContent('R$ 44,88');
    expect(screen.getByText(/o vencimento continua em 08\/06\/2027/)).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Cartão' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Pix' })).toBeInTheDocument();
  });

  it('trocar rápido para o Pix: o formulário do cartão, ainda abrindo, fica escondido em vez de sair no meio', async () => {
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY }) });
    const pay = await screen.findByText('Pagar com o cartão de teste');
    await userEvent.click(screen.getByRole('tab', { name: 'Pix' }));
    expect(screen.getByRole('button', { name: 'Gerar QR code do Pix' })).toBeInTheDocument();
    expect(pay).toBeInTheDocument();
    expect(pay).not.toBeVisible();
  });

  it('cartão aprovado: manda o pagamento avulso com o payment_method_id e termina', async () => {
    const onDone = vi.fn();
    const upgrade = vi.fn(() => ({ status: 'approved', attemptId: 'K1' }));
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': upgrade }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(upgrade.mock.calls[0])).toContain('{"method":"card","cardToken":"tok_up","paymentMethodId":"visa","cardLast4":"4242"}');
  });

  it('cartão aprovado mas o Pro não aplicado (409 upgrade_held): mostra o aviso da API no lugar do formulário e não espera o Pro', async () => {
    const onDone = vi.fn();
    const detail = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
    const upgrade = vi.fn(() => {
      throw new ApiError(409, 'Conflito', detail, [], 'upgrade_held');
    });
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': upgrade }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(detail);
    // Sem o formulário, para ninguém pagar a diferença de novo.
    expect(screen.queryByRole('button', { name: 'Pagar com o cartão de teste' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Pix' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Pagamento em análise/)).not.toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('já há um pagamento da diferença em andamento (409 upgrade_in_progress): mostra o aviso e tira o formulário', async () => {
    const detail = 'Já existe um pagamento da diferença em andamento.';
    const upgrade = vi.fn(() => {
      throw new ApiError(409, 'Conflito', detail, [], 'upgrade_in_progress');
    });
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': upgrade }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(detail);
    expect(screen.queryByRole('button', { name: 'Pagar com o cartão de teste' })).not.toBeInTheDocument();
  });

  describe('cartão em análise que muda depois (billing.upgradePayment, CodeRabbit PR #50, 8)', () => {
    async function payPending(after: SubscriptionDTO) {
      let changed = false;
      const getSub = vi.fn(() => (changed ? after : ESSENTIAL_YEARLY));
      const onDone = vi.fn();
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, {
        api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': () => ({ status: 'pending', attemptId: 'K1' }) }),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
      expect(await screen.findByText(/Pagamento em análise/)).toBeInTheDocument();
      changed = true;
      await vi.advanceTimersByTimeAsync(5_100);
      return onDone;
    }

    it('recusado: encerra a espera, mostra o erro e volta o formulário para tentar de novo', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const detail = 'Cartão recusado. Confira os dados ou use outro cartão.';
        const onDone = await payPending({
          ...ESSENTIAL_YEARLY,
          billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'rejected', detail, attemptId: 'K1', resumable: false } },
        });
        expect(await screen.findByRole('alert')).toHaveTextContent(detail);
        expect(screen.queryByText(/Pagamento em análise/)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Pagar com o cartão de teste' })).toBeInTheDocument();
        expect(onDone).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('pago mas não aplicado (held): encerra a espera e mostra o aviso, sem o formulário', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const detail = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
        await payPending({ ...ESSENTIAL_YEARLY, billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'held', detail, attemptId: 'K1', resumable: false } } });
        expect(await screen.findByRole('alert')).toHaveTextContent(detail);
        expect(screen.queryByRole('button', { name: 'Pagar com o cartão de teste' })).not.toBeInTheDocument();
        expect(screen.queryByText(/Pagamento em análise/)).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('um "recusado" de outra tentativa não encerra a espera da tentativa atual (attemptId, 2a rodada, 7)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // O resumo ainda traz a recusa da tentativa anterior (K0) enquanto a nova (K1) está em análise.
      const stale: SubscriptionDTO = {
        ...ESSENTIAL_YEARLY,
        billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'rejected', detail: 'Recusado antes.', attemptId: 'K0', resumable: false } },
      };
      const onDone = vi.fn();
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, {
        api: fakeApi({ 'GET /me/subscription': stale, 'POST /billing/upgrade': () => ({ status: 'pending', attemptId: 'K1' }) }),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
      expect(await screen.findByText(/Pagamento em análise/)).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(screen.getByText(/Pagamento em análise/)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(onDone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ao reabrir com o cartão em análise (pending), mostra "Pagamento em análise" sem formulário e termina quando vira Pro (2a rodada, 6)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let approved = false;
      const pending: SubscriptionDTO = {
        ...ESSENTIAL_YEARLY,
        billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'pending', detail: null, attemptId: 'K1', resumable: false } },
      };
      const getSub = vi.fn(() => (approved ? NOW_PRO : pending));
      const onDone = vi.fn();
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': getSub }) });
      expect(await screen.findByText(/Pagamento em análise/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pagar com o cartão de teste' })).not.toBeInTheDocument();
      approved = true;
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  describe('tentativa no cartão sem pagamento criado (resumable, CodeRabbit PR #50, 3a rodada)', () => {
    const RESUMABLE: SubscriptionDTO = {
      ...ESSENTIAL_YEARLY,
      billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'pending', detail: null, attemptId: 'K7', resumable: true } },
    };

    it('oferece "Tentar de novo", que reenvia com a mesma tentativa (attemptId), sem criar outra', async () => {
      const onDone = vi.fn();
      const upgrade = vi.fn(() => ({ status: 'approved', attemptId: 'K7' }));
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': RESUMABLE, 'POST /billing/upgrade': upgrade }) });
      expect(await screen.findByText('Ainda não recebemos a confirmação do seu pagamento. Se quiser, tente de novo: usamos a mesma tentativa, sem cobrar duas vezes.')).toBeInTheDocument();
      expect(screen.queryByText(/Pagamento em análise/)).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(upgrade.mock.calls[0])).toContain('"attemptId":"K7"');
    });

    it('segue acompanhando a tentativa: se ela for aplicada depois, mostra o sucesso; até lá mantém o "Tentar de novo" (4a revisão, d)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let applied = false;
        const getSub = vi.fn(() => (applied ? NOW_PRO : RESUMABLE));
        const onDone = vi.fn();
        renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': getSub }) });
        expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
        await vi.advanceTimersByTimeAsync(5_100);
        expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
        expect(onDone).not.toHaveBeenCalled();
        applied = true;
        await vi.advanceTimersByTimeAsync(5_100);
        await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
      } finally {
        vi.useRealTimers();
      }
    });

    it('se a tentativa acompanhada for recusada: para a consulta, mostra o motivo e volta o formulário (último ajuste, c)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const detail = 'Cartão recusado. Confira os dados ou use outro cartão.';
        let refused = false;
        const rejected: SubscriptionDTO = {
          ...ESSENTIAL_YEARLY,
          billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'card', status: 'rejected', detail, attemptId: 'K7', resumable: false } },
        };
        const getSub = vi.fn(() => (refused ? rejected : RESUMABLE));
        renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': getSub }) });
        expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
        refused = true;
        await vi.advanceTimersByTimeAsync(5_100);
        expect(await screen.findByRole('alert')).toHaveTextContent(detail);
        expect(screen.getByRole('button', { name: 'Pagar com o cartão de teste' })).toBeInTheDocument();
        const calls = getSub.mock.calls.length;
        await vi.advanceTimersByTimeAsync(15_000);
        expect(getSub.mock.calls.length).toBe(calls);
      } finally {
        vi.useRealTimers();
      }
    });

    it('se a tentativa mudou (409 upgrade_attempt_changed), mostra o aviso e busca o resumo de novo', async () => {
      const detail = 'Essa tentativa de pagamento mudou. Recarregue a página e tente de novo.';
      const getSub = vi.fn(() => RESUMABLE);
      const upgrade = vi.fn(() => {
        throw new ApiError(409, 'Conflito', detail, [], 'upgrade_attempt_changed');
      });
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': upgrade }) });
      await userEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
      expect(await screen.findByText(detail)).toBeInTheDocument();
      await waitFor(() => expect(getSub).toHaveBeenCalledTimes(2));
    });
  });

  it('ao abrir com um pagamento já retido (held), mostra o aviso e não oferece pagar de novo', async () => {
    const detail = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
    const held: SubscriptionDTO = { ...ESSENTIAL_YEARLY, billing: { ...ESSENTIAL_YEARLY.billing!, upgradePayment: { method: 'pix', status: 'held', detail, attemptId: 'ORD-UP', resumable: false } } };
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': held }) });
    expect(await screen.findByRole('alert')).toHaveTextContent(detail);
    expect(screen.queryByRole('tab', { name: 'Pix' })).not.toBeInTheDocument();
  });

  it('cartão em análise (202): espera o aviso e termina quando a conta vira Pro', async () => {
    const onDone = vi.fn();
    let approved = false;
    const getSub = vi.fn(() => (approved ? NOW_PRO : ESSENTIAL_YEARLY));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, {
        api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': () => ({ status: 'pending', attemptId: 'K1' }) }),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Pagar com o cartão de teste' }));
      expect(await screen.findByText(/Pagamento em análise/)).toBeInTheDocument();
      expect(onDone).not.toHaveBeenCalled();
      approved = true;
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Pix: o prazo vem do expiresAt da API, e o QR vencido mostra "Este código venceu" com "Gerar outro" (CodeRabbit 5)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-09T15:00:00.000Z') });
    try {
      // QR reaproveitado: vence às 15:10 UTC (12:10 em São Paulo), não 30 minutos depois de agora.
      const upgrade = vi.fn(() => ({ orderId: 'ORD-UP', qrCode: '00020126up', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2026-12-09T15:10:00.000Z' }));
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={vi.fn()} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': upgrade }) });
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(await screen.findByText('Esperando o pagamento… O código vale até 12:10.')).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000);
      // Logo depois de vencer, ainda confere se o pagamento chegou (2a rodada do CodeRabbit, 4).
      expect(await screen.findByText(/Se você já pagou, ainda estamos conferindo/)).toBeInTheDocument();
      expect(screen.queryByRole('img', { name: 'QR code do Pix' })).not.toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
      expect(await screen.findByText('Este código venceu.')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Gerar outro' }));
      await waitFor(() => expect(upgrade).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Pix vencido: se o Pro chega nos minutos seguintes, ainda dá sucesso (CodeRabbit PR #50, 2a rodada, 4)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-09T15:00:00.000Z') });
    try {
      let paid = false;
      const nowPro: SubscriptionDTO = { ...ESSENTIAL_YEARLY, plan: 'pro', billing: { ...ESSENTIAL_YEARLY.billing!, paidPlan: 'pro', yearlyUpgrade: null } };
      const getSub = vi.fn(() => (paid ? nowPro : ESSENTIAL_YEARLY));
      const upgrade = vi.fn(() => ({ orderId: 'ORD-UP', qrCode: '00020126up', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2026-12-09T15:10:00.000Z' }));
      const onDone = vi.fn();
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': upgrade }) });
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000);
      expect(await screen.findByText(/Se você já pagou, ainda estamos conferindo/)).toBeInTheDocument();
      paid = true;
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Pix: se o pagamento anterior já tinha sido pago, a API aplica o Pro e responde approved, sem QR; a tela termina (Backend 024a06d)', async () => {
    const onDone = vi.fn();
    const upgrade = vi.fn(() => ({ status: 'approved', attemptId: 'K1' }));
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': upgrade }) });
    await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
    await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('img', { name: 'QR code do Pix' })).not.toBeInTheDocument();
  });

  it('Pix já pago e ainda por aplicar (pending): espera com o cartão travado, e termina quando a conta vira Pro', async () => {
    const onDone = vi.fn();
    let sub = ESSENTIAL_YEARLY;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': () => sub, 'POST /billing/upgrade': { status: 'pending', attemptId: 'ORD-UP' } }) });
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(await screen.findByText(/não precisa pagar de novo/)).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Cartão' })).toBeDisabled();
      expect(onDone).not.toHaveBeenCalled();
      sub = { ...ESSENTIAL_YEARLY, plan: 'pro' };
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Pix pago e retido (409 upgrade_held): o aviso da API fica na tela, sem outro QR nem cartão', async () => {
    const onDone = vi.fn();
    const held = () => new ApiError(409, 'Conflito', 'Recebemos o pagamento e vamos acertar.', [], 'upgrade_held');
    renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': ESSENTIAL_YEARLY, 'POST /billing/upgrade': held }) });
    await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
    await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Recebemos o pagamento e vamos acertar.');
    expect(screen.queryByRole('button', { name: 'Gerar QR code do Pix' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Cartão' })).toBeDisabled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('Pix: gera o QR da diferença e termina quando a conta vira Pro', async () => {
    const onDone = vi.fn();
    let approved = false;
    const getSub = vi.fn(() => (approved ? NOW_PRO : ESSENTIAL_YEARLY));
    const upgrade = vi.fn(() => ({ orderId: 'ORD-UP', qrCode: '00020126up', qrCodeBase64: 'iVBORw0KGgo=', expiresAt: '2099-01-01T15:30:00.000Z' }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp(<YearlyUpgrade quote={QUOTE} onDone={onDone} />, { api: fakeApi({ 'GET /me/subscription': getSub, 'POST /billing/upgrade': upgrade }) });
      await userEvent.click(await screen.findByRole('tab', { name: 'Pix' }));
      await userEvent.click(screen.getByRole('button', { name: 'Gerar QR code do Pix' }));
      expect(JSON.stringify(upgrade.mock.calls[0])).toContain('{"method":"pix"}');
      expect(await screen.findByRole('img', { name: 'QR code do Pix' })).toBeInTheDocument();
      expect(onDone).not.toHaveBeenCalled();
      approved = true;
      await vi.advanceTimersByTimeAsync(5_100);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });
});
