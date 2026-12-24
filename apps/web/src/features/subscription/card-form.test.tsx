import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CardForm, CardTabForm } from './card-form';

type BrickProps = { initialization: unknown; customization: unknown; onSubmit: unknown; onError: (e: { type: string }) => void; onReady: () => void };
const brick = vi.hoisted(() => ({ renders: [] as BrickProps[] }));
vi.mock('@mercadopago/sdk-react', () => ({
  CardPayment: (props: BrickProps) => {
    brick.renders.push(props);
    return <p>formulário do cartão</p>;
  },
}));

describe('CardForm', () => {
  it('um erro mostra a mensagem sem recriar o formulário do Mercado Pago (props iguais, CodeRabbit)', async () => {
    const onToken = vi.fn(async () => {});
    render(<CardForm amountCents={1999} onToken={onToken} />);
    const first = brick.renders.at(-1)!;
    act(() => first.onError({ type: 'critical' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/não carregou/);
    const after = brick.renders.at(-1)!;
    expect(brick.renders.length).toBeGreaterThan(1);
    expect(after.initialization).toBe(first.initialization);
    expect(after.customization).toBe(first.customization);
    expect(after.onSubmit).toBe(first.onSubmit);
    expect(after.onError).toBe(first.onError);
  });

  it('passa o token, o final do cartão e o payment_method_id do Brick (pagamento avulso, sub-projeto 26)', async () => {
    const onToken = vi.fn(async () => {});
    render(<CardForm amountCents={1999} onToken={onToken} />);
    const submit = brick.renders.at(-1)!.onSubmit as (f: unknown, a: unknown) => Promise<void>;
    await act(() => submit({ token: 'tok_1', payment_method_id: 'visa' }, { lastFourDigits: '4242' }));
    expect(onToken).toHaveBeenCalledWith('tok_1', '4242', 'visa');
  });
});

describe('CardTabForm', () => {
  const onToken = vi.fn(async () => {});
  const form = () => screen.queryByText('formulário do cartão');

  it('trocar para o Pix antes de o Brick abrir só o esconde; ele sai quando termina de abrir', () => {
    const { rerender } = render(<CardTabForm active amountCents={4488} onToken={onToken} />);
    rerender(<CardTabForm active={false} amountCents={4488} onToken={onToken} />);
    // Sem o contêiner na página, o Mercado Pago responde "Could not find the Brick container".
    expect(form()).toBeInTheDocument();
    expect(form()).not.toBeVisible();
    act(() => brick.renders.at(-1)!.onReady());
    expect(form()).not.toBeInTheDocument();
  });

  it('o Brick que falha ao abrir também sai, e voltar ao cartão tenta de novo', () => {
    const { rerender } = render(<CardTabForm active amountCents={4488} onToken={onToken} />);
    rerender(<CardTabForm active={false} amountCents={4488} onToken={onToken} />);
    act(() => brick.renders.at(-1)!.onError({ type: 'critical' }));
    expect(form()).not.toBeInTheDocument();
    rerender(<CardTabForm active amountCents={4488} onToken={onToken} />);
    expect(form()).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('com o Brick já aberto, trocar para o Pix o desmonta na hora, e voltar abre outro', () => {
    const { rerender } = render(<CardTabForm active amountCents={4488} onToken={onToken} />);
    act(() => brick.renders.at(-1)!.onReady());
    expect(form()).toBeVisible();
    rerender(<CardTabForm active={false} amountCents={4488} onToken={onToken} />);
    expect(form()).not.toBeInTheDocument();
    rerender(<CardTabForm active amountCents={4488} onToken={onToken} />);
    expect(form()).toBeVisible();
    rerender(<CardTabForm active={false} amountCents={4488} onToken={onToken} />);
    expect(form()).toBeInTheDocument();
  });
});
