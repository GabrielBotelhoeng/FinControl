import { CardPayment } from '@mercadopago/sdk-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';

type BrickProps = ComponentProps<typeof CardPayment>;

type CardFormProps = {
  amountCents: number;
  /** `paymentMethodId` (ex.: 'visa') é o que o pagamento avulso da Payments API exige (sub-projeto 26). */
  onToken: (token: string, last4: string | null, paymentMethodId: string) => Promise<void>;
  /** Texto do botão do Brick; sem ele, fica o padrão ("Pagar"). Na troca de cartão não há pagamento. */
  submitLabel?: string;
  /** O Brick terminou de abrir, ou falhou de vez. Precisa ser estável, como as outras props do Brick. */
  onOpened?: () => void;
};

/**
 * O formulário oficial do Mercado Pago (Card Payment Brick, M2): o número do cartão vai direto ao Mercado Pago, e a
 * API recebe só o token de uso único. Sem parcelas e só crédito (é uma assinatura).
 */
export function CardForm({ amountCents, onToken, submitLabel, onOpened }: CardFormProps) {
  const [error, setError] = useState<string | null>(null);
  // Props estáveis: objetos ou funções novos a cada render (por exemplo, ao mostrar um erro) recriariam o formulário
  // do Mercado Pago e apagariam o que a pessoa digitou. O onToken vem de um ref, porque o pai o recria a cada render.
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);
  const initialization = useMemo(() => ({ amount: amountCents / 100 }), [amountCents]);
  const customization = useMemo(
    () => ({
      paymentMethods: { minInstallments: 1, maxInstallments: 1, types: { excluded: ['debit_card', 'prepaid_card'] } },
      // O título padrão do Brick é "Cartão de crédito ou débito", mesmo com o débito excluído.
      visual: { texts: { formTitle: 'Cartão de crédito', ...(submitLabel ? { formSubmit: submitLabel } : {}) } },
    }),
    [submitLabel],
  ) as BrickProps['customization'];
  const onSubmit = useCallback<NonNullable<BrickProps['onSubmit']>>(async (formData, additionalData) => {
    setError(null);
    try {
      await onTokenRef.current(formData.token, additionalData?.lastFourDigits ?? null, formData.payment_method_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir agora. Tente de novo.');
      // Rejeitar devolve o Brick ao estado de edição, para a pessoa corrigir ou trocar o cartão.
      throw err;
    }
  }, []);
  const onError = useCallback<NonNullable<BrickProps['onError']>>(
    (err) => {
      setError('O formulário do cartão não carregou. Recarregue a página e tente de novo.');
      if (err.type === 'critical') onOpened?.();
    },
    [onOpened],
  );
  return (
    <div className="grid gap-3">
      <CardPayment initialization={initialization} customization={customization} onSubmit={onSubmit} onError={onError} onReady={onOpened} />
      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] bg-expense-soft px-4 py-3 text-sm font-semibold text-expense">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * O cartão ao lado do Pix. O SDK só desmonta um Brick que já abriu: se o contêiner sai antes, a abertura segue sozinha e
 * falha com "Could not find the Brick container". Por isso, ao trocar de aba no meio da abertura, o formulário fica
 * escondido até o Brick abrir (ou falhar), e só então sai.
 */
export function CardTabForm({ active, ...form }: Omit<CardFormProps, 'onOpened'> & { active: boolean }) {
  const [phase, setPhase] = useState<'off' | 'opening' | 'open'>(active ? 'opening' : 'off');
  // Ajustado na renderização, e não num efeito: cada volta ao cartão abre um Brick novo.
  if (active && phase === 'off') setPhase('opening');
  if (!active && phase === 'open') setPhase('off');
  const onOpened = useCallback(() => setPhase((p) => (p === 'opening' ? 'open' : p)), []);
  if (!active && phase !== 'opening') return null;
  return (
    <div hidden={!active}>
      <CardForm {...form} onOpened={onOpened} />
    </div>
  );
}
