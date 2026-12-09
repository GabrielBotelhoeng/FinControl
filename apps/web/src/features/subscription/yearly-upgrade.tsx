import { todayInSaoPaulo, type YearlyUpgradeDTO } from '@fincontrol/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { formatBRL, formatDate } from '../../lib/format';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { useSubscription } from './api';
import { useUpgradeCard } from './billing-api';
import { CardForm } from './card-form';
import { UpgradePixCharge } from './pix-charge';

type Method = 'card' | 'pix';

/** A conta explicada da U8: "Você paga só a diferença dos N dias que faltam (R$ X,XX); o vencimento continua em dd/mm/aaaa." */
export function upgradeExplanation(quote: YearlyUpgradeDTO): string {
  const days = quote.daysLeft === 1 ? 'do 1 dia que falta' : `dos ${quote.daysLeft} dias que faltam`;
  const end = formatDate(todayInSaoPaulo(new Date(quote.periodEnd)));
  return `Você paga só a diferença ${days} (${formatBRL(quote.amountCents)}); o vencimento continua em ${end}.`;
}

export const upgradeButtonLabel = (quote: YearlyUpgradeDTO) => `Mudar para o Pro por ${formatBRL(quote.amountCents)} agora`;

/**
 * Sub-projeto 26 (U2, U8): pagar a diferença do upgrade do Essencial anual para o Pro anual, no cartão (pagamento avulso
 * pelo Brick) ou no Pix. A conta só vira Pro com o pagamento aprovado; `onDone` é chamado nessa hora.
 */
export function YearlyUpgrade({ quote, onDone }: { quote: YearlyUpgradeDTO; onDone: () => void }) {
  const [method, setMethod] = useState<Method>('card');
  const [waiting, setWaiting] = useState(false);
  const card = useUpgradeCard();
  const sub = useSubscription({ refetchInterval: waiting ? 5_000 : false });
  const available = sub.data?.billing?.available === true && ensureMercadoPago();

  // Cartão em análise (202): a conta vira Pro quando o aviso do Mercado Pago chega.
  const approvedLater = waiting && sub.data?.plan === 'pro';
  useEffect(() => {
    if (approvedLater) {
      toast.success('Pagamento aprovado. O Pro já está liberado.');
      onDone();
    }
  }, [approvedLater, onDone]);

  return (
    <div className="grid gap-4">
      <p className="text-sm">{upgradeExplanation(quote)}</p>
      {!available ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          O pagamento está indisponível agora. Tente de novo em alguns minutos.
        </p>
      ) : waiting ? (
        <p role="status" className="text-sm font-semibold">
          Pagamento em análise… O Pro é liberado assim que o Mercado Pago aprovar.
        </p>
      ) : (
        <>
          <div role="tablist" aria-label="Forma de pagamento" className="flex gap-2">
            {(['card', 'pix'] as const).map((m) => (
              <button
                key={m}
                role="tab"
                type="button"
                aria-selected={method === m}
                onClick={() => setMethod(m)}
                className="rounded-full px-4 py-2 text-sm font-semibold aria-selected:bg-brand aria-selected:text-brand-fg"
              >
                {m === 'card' ? 'Cartão' : 'Pix'}
              </button>
            ))}
          </div>
          {method === 'card' ? (
            <CardForm
              amountCents={quote.amountCents}
              onToken={async (cardToken, last4, paymentMethodId) => {
                const result = await card.mutateAsync({ method: 'card', cardToken, paymentMethodId, ...(last4 ? { cardLast4: last4 } : {}) });
                if (result.status === 'pending') {
                  setWaiting(true);
                  return;
                }
                toast.success('Pagamento aprovado. O Pro já está liberado.');
                onDone();
              }}
            />
          ) : (
            <UpgradePixCharge amountCents={quote.amountCents} onPaid={onDone} />
          )}
        </>
      )}
    </div>
  );
}
