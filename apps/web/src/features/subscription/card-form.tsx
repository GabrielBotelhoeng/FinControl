import { CardPayment } from '@mercadopago/sdk-react';
import { useState } from 'react';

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
  onToken: (token: string, last4: string | null) => Promise<void>;
  /** Texto do botão do Brick; sem ele, fica o padrão ("Pagar"). Na troca de cartão não há pagamento. */
  submitLabel?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="grid gap-3">
      <CardPayment
        initialization={{ amount: amountCents / 100 }}
        customization={{
          paymentMethods: { minInstallments: 1, maxInstallments: 1, types: { excluded: ['debit_card', 'prepaid_card'] } },
          // O título padrão do Brick é "Cartão de crédito ou débito", mesmo com o débito excluído.
          visual: { texts: { formTitle: 'Cartão de crédito', ...(submitLabel ? { formSubmit: submitLabel } : {}) } },
        }}
        onSubmit={async (formData, additionalData) => {
          setError(null);
          try {
            await onToken(formData.token, additionalData?.lastFourDigits ?? null);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Não foi possível concluir agora. Tente de novo.');
            // Rejeitar devolve o Brick ao estado de edição, para a pessoa corrigir ou trocar o cartão.
            throw err;
          }
        }}
        onError={() => setError('O formulário do cartão não carregou. Recarregue a página e tente de novo.')}
      />
      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] bg-expense-soft px-4 py-3 text-sm font-semibold text-expense">
          {error}
        </p>
      )}
    </div>
  );
}
