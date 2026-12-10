import { CardPayment } from '@mercadopago/sdk-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';

type BrickProps = ComponentProps<typeof CardPayment>;

/**
 * O formulário oficial do Mercado Pago (Card Payment Brick, M2): o número do cartão vai direto ao Mercado Pago, e a
 * API recebe só o token de uso único. Sem parcelas e só crédito (é uma assinatura).
 */
export function CardForm({
  amountCents,
  onToken,
  submitLabel,
}: {
  amountCents: number;
  /** `paymentMethodId` (ex.: 'visa') é o que o pagamento avulso da Payments API exige (sub-projeto 26). */
  onToken: (token: string, last4: string | null, paymentMethodId: string) => Promise<void>;
  /** Texto do botão do Brick; sem ele, fica o padrão ("Pagar"). Na troca de cartão não há pagamento. */
  submitLabel?: string;
}) {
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
  const onError = useCallback(() => setError('O formulário do cartão não carregou. Recarregue a página e tente de novo.'), []);
  return (
    <div className="grid gap-3">
      <CardPayment initialization={initialization} customization={customization} onSubmit={onSubmit} onError={onError} />
      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] bg-expense-soft px-4 py-3 text-sm font-semibold text-expense">
          {error}
        </p>
      )}
    </div>
  );
}
