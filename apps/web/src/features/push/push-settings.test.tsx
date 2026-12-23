import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeApi } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { forgetThisDevice, type BrowserSubscription, type PushClient } from './push-client';
import { PushSettings } from './push-settings';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const SUB: BrowserSubscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } };

function client(over: Partial<PushClient> = {}): PushClient {
  return {
    support: () => 'supported',
    permission: () => 'default',
    current: async () => null,
    subscribe: vi.fn(async () => SUB),
    endpoint: vi.fn(async () => SUB.endpoint),
    unsubscribe: vi.fn(async () => SUB.endpoint),
    ...over,
  };
}

const api = (enabled = true) =>
  fakeApi({
    'GET /push/config': { enabled, publicKey: enabled ? 'BKey' : null },
    'POST /push/subscriptions': undefined,
    'POST /push/unsubscribe': undefined,
    'POST /push/test': { sent: 1 },
  });

const group = () => screen.findByRole('group', { name: 'Avisos no celular e no navegador' });

describe('PushSettings (W4)', () => {
  afterEach(() => vi.clearAllMocks());

  it('ativar pede a permissão pelo navegador e grava a assinatura na API', async () => {
    const c = client();
    const a = api();
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    await userEvent.click(await screen.findByRole('button', { name: 'Receber no celular e no navegador' }));
    expect(c.subscribe).toHaveBeenCalledWith('BKey');
    expect(a.post).toHaveBeenCalledWith('/push/subscriptions', SUB);
    expect(await screen.findByText('Ligado neste aparelho')).toBeInTheDocument();
  });

  it('ligado: confirma a assinatura no servidor, manda o aviso de teste e desliga neste aparelho', async () => {
    const c = client({ permission: () => 'granted', current: async () => SUB });
    const a = api();
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    // Assinatura que já estava no navegador (de outra conta, ou apagada no servidor) passa a ser desta conta.
    await waitFor(() => expect(a.post).toHaveBeenCalledWith('/push/subscriptions', SUB));
    await userEvent.click(await screen.findByRole('button', { name: 'Enviar um aviso de teste' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Aviso de teste enviado. Ele chega em alguns segundos.'));
    await userEvent.click(screen.getByRole('button', { name: 'Desligar neste aparelho' }));
    expect(a.post).toHaveBeenCalledWith('/push/unsubscribe', { endpoint: SUB.endpoint });
    expect(await screen.findByRole('button', { name: 'Receber no celular e no navegador' })).toBeInTheDocument();
  });

  it('permissão negada mostra o erro e continua desligado', async () => {
    const c = client({ subscribe: vi.fn(async () => Promise.reject(new Error('Sem permissão para mostrar avisos neste navegador.'))) });
    const a = api();
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    await userEvent.click(await screen.findByRole('button', { name: 'Receber no celular e no navegador' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Sem permissão para mostrar avisos neste navegador.'));
    expect(a.post).not.toHaveBeenCalledWith('/push/subscriptions', expect.anything());
  });

  it.each([
    ['servidor sem chaves', { enabled: false }, client(), 'ainda não estão disponíveis'],
    ['conta demo', { isDemo: true }, client(), 'conta de verdade'],
    ['iPhone sem instalar', {}, client({ support: () => 'ios-needs-install' }), 'Adicionar à Tela de Início'],
    ['navegador sem suporte', {}, client({ support: () => 'unsupported' }), 'Este navegador não recebe avisos'],
    ['bloqueado', {}, client({ permission: () => 'denied' }), 'bloqueados neste navegador'],
  ])('%s: explica e não mostra o botão', async (_name, opts, c, text) => {
    const o = opts as { enabled?: boolean; isDemo?: boolean };
    renderApp(<PushSettings isDemo={o.isDemo ?? false} client={c} />, { api: api(o.enabled ?? true) });
    const box = await group();
    await waitFor(() => expect(box).toHaveTextContent(text));
    expect(screen.queryByRole('button', { name: 'Receber no celular e no navegador' })).not.toBeInTheDocument();
  });

  it('se o servidor não confirma a assinatura, mostra desligado (não finge que está ligado)', async () => {
    const c = client({ permission: () => 'granted', current: async () => SUB });
    const a = fakeApi({ 'GET /push/config': { enabled: true, publicKey: 'BKey' }, 'POST /push/subscriptions': () => new Error('rede') });
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    expect(await screen.findByRole('button', { name: 'Receber no celular e no navegador' })).toBeInTheDocument();
    expect(screen.queryByText('Ligado neste aparelho')).not.toBeInTheDocument();
  });

  it('sair da conta cancela a assinatura deste navegador (forgetThisDevice), sem travar se falhar', async () => {
    const ok = client();
    await forgetThisDevice(ok);
    expect(ok.unsubscribe).toHaveBeenCalled();
    const broken = client({ unsubscribe: vi.fn(async () => Promise.reject(new Error('sem rede'))) });
    await expect(forgetThisDevice(broken)).resolves.toBe(false);
    const unsupported = client({ support: () => 'unsupported' });
    await forgetThisDevice(unsupported);
    expect(unsupported.unsubscribe).not.toHaveBeenCalled();
  });

  it.each(['responde', 'recusa', 'não responde no prazo'])(
    'a pessoa liga os avisos enquanto a saída espera o servidor, que %s: cancelar no navegador é o último passo, e nada sobra (CodeRabbit, PR #59)', async (server) => {
      vi.useFakeTimers();
      try {
        let current: BrowserSubscription | null = SUB;
        const c = client({ unsubscribe: vi.fn(async () => ((current = null), SUB.endpoint)) });
        let settle = () => {};
        const drop = vi.fn(() => new Promise<void>((resolve, reject) => (settle = server === 'recusa' ? () => reject(new Error('401')) : resolve)));
        const leaving = forgetThisDevice(c, drop);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(drop).toHaveBeenCalledWith(SUB.endpoint);
        expect(c.unsubscribe).not.toHaveBeenCalled();
        current = { ...SUB, endpoint: 'https://push/nova' };
        if (server === 'não responde no prazo') await vi.advanceTimersByTimeAsync(2_100);
        else settle();
        await expect(leaving).resolves.toBe(true);
        expect(c.unsubscribe).toHaveBeenCalledTimes(1);
        expect(current).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('os avisos deste aparelho foram limpos com a tela aberta (outra conta entrou): ela passa a mostrar desligado', async () => {
    const c = client({ permission: () => 'granted', current: async () => SUB });
    renderApp(<PushSettings isDemo={false} client={c} />, { api: api() });
    expect(await screen.findByText('Ligado neste aparelho')).toBeInTheDocument();
    await act(() => forgetThisDevice(c));
    expect(await screen.findByRole('button', { name: 'Receber no celular e no navegador' })).toBeInTheDocument();
  });

  it.each([['ao abrir a tela', true], ['ao clicar em ligar', false]])(
    'avisos limpos com o POST da assinatura no ar (%s): a resposta atrasada não volta a mostrar ligado (CodeRabbit, PR #53)', async (_name, alreadyOn) => {
      let answer = () => {};
      const c = client({ permission: () => 'granted', current: async () => (alreadyOn ? SUB : null) });
      const a = fakeApi({
        'GET /push/config': { enabled: true, publicKey: 'BKey' },
        'POST /push/subscriptions': () => new Promise<void>((resolve) => (answer = resolve)),
      });
      renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
      const turnOn = { name: 'Receber no celular e no navegador' };
      if (!alreadyOn) await userEvent.click(await screen.findByRole('button', turnOn));
      await waitFor(() => expect(a.post).toHaveBeenCalledWith('/push/subscriptions', SUB));
      await act(() => forgetThisDevice(c));
      await act(async () => answer());
      await waitFor(() => expect(screen.getByRole('button', turnOn)).toBeEnabled());
      expect(screen.queryByText('Ligado neste aparelho')).not.toBeInTheDocument();
      expect(toast.success).not.toHaveBeenCalled();
    },
  );

  it('erro atrasado da confirmação inicial, com os avisos já ligados de novo: continua mostrando ligado (CodeRabbit, PR #53)', async () => {
    let failFirst = () => {};
    let posts = 0;
    const c = client({ permission: () => 'granted', current: async () => SUB });
    const a = fakeApi({
      'GET /push/config': { enabled: true, publicKey: 'BKey' },
      'POST /push/subscriptions': () => (posts++ === 0 ? new Promise((_, reject) => (failFirst = () => reject(new Error('rede')))) : undefined),
    });
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    await waitFor(() => expect(a.post).toHaveBeenCalledTimes(1));
    await act(() => forgetThisDevice(c));
    await userEvent.click(await screen.findByRole('button', { name: 'Receber no celular e no navegador' }));
    expect(await screen.findByText('Ligado neste aparelho')).toBeInTheDocument();
    await act(async () => failFirst());
    expect(screen.getByText('Ligado neste aparelho')).toBeInTheDocument();
  });

  it('avisos limpos enquanto o navegador ainda inscrevia: a inscrição não é ligada à conta no servidor', async () => {
    let subscribed = () => {};
    const c = client({ subscribe: vi.fn(() => new Promise<BrowserSubscription>((resolve) => (subscribed = () => resolve(SUB)))) });
    const a = api();
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    await userEvent.click(await screen.findByRole('button', { name: 'Receber no celular e no navegador' }));
    await act(() => forgetThisDevice(c));
    await act(async () => subscribed());
    expect(a.post).not.toHaveBeenCalledWith('/push/subscriptions', SUB);
  });

  it('desligar no navegador mostra desligado mesmo se o servidor falhar', async () => {
    const c = client({ permission: () => 'granted', current: async () => SUB });
    const a = fakeApi({
      'GET /push/config': { enabled: true, publicKey: 'BKey' },
      'POST /push/subscriptions': undefined,
      'POST /push/unsubscribe': () => new Error('rede'),
    });
    renderApp(<PushSettings isDemo={false} client={c} />, { api: a });
    await userEvent.click(await screen.findByRole('button', { name: 'Desligar neste aparelho' }));
    expect(await screen.findByRole('button', { name: 'Receber no celular e no navegador' })).toBeInTheDocument();
  });

  it('erro ao carregar a configuração mostra a mensagem e "Tentar de novo"', async () => {
    let fail = true;
    const a = fakeApi({ 'GET /push/config': () => (fail ? new Error('rede') : { enabled: true, publicKey: 'BKey' }) });
    renderApp(<PushSettings isDemo={false} client={client()} />, { api: a });
    expect(await screen.findByText('Não foi possível verificar os avisos no celular.')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('button', { name: 'Receber no celular e no navegador' })).toBeInTheDocument();
  });
});
