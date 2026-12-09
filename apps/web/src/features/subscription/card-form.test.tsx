import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CardForm } from './card-form';

type BrickProps = { initialization: unknown; customization: unknown; onSubmit: unknown; onError: () => void };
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
    act(() => first.onError());
    expect(await screen.findByRole('alert')).toHaveTextContent(/não carregou/);
    const after = brick.renders.at(-1)!;
    expect(brick.renders.length).toBeGreaterThan(1);
    expect(after.initialization).toBe(first.initialization);
    expect(after.customization).toBe(first.customization);
    expect(after.onSubmit).toBe(first.onSubmit);
    expect(after.onError).toBe(first.onError);
  });
});
