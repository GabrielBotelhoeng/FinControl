import { todayInSaoPaulo, UPGRADE_HELD, UPGRADE_IN_PROGRESS, type YearlyUpgradeDTO } from '@fincontrol/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '../../lib/api-client';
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
const HELD_FALLBACK = 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
const REJECTED_FALLBACK = 'Cartão recusado. Confira os dados ou use outro cartão.';

export function YearlyUpgrade({ quote, onDone }: { quote: YearlyUpgradeDTO; onDone: () => void }) {
  const [method, setMethod] = useState<Method>('card');
  // A tentativa do cartão em análise (202): só o status dessa tentativa (attemptId) encerra a espera.
  const [attempt, setAttempt] = useState<string | null>(null);
  const [heldByApi, setHeldByApi] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const card = useUpgradeCard();
  const [polling, setPolling] = useState(false);
  const sub = useSubscription({ refetchInterval: polling ? 5_000 : false });
  const available = sub.data?.billing?.available === true && ensureMercadoPago();
  const payment = sub.data?.billing?.upgradePayment ?? null;
  // Pago mas não aplicado: vale também ao abrir a tela; o upgrade fica bloqueado até o acerto manual.
  const held = heldByApi ?? (payment?.status === 'held' ? (payment.detail ?? HELD_FALLBACK) : null);
  // Ao reabrir com um cartão ainda em análise, retoma a espera dessa tentativa, sem o formulário. (Um Pix em aberto
  // não entra aqui: gerar o QR de novo devolve a mesma order, e a pessoa ainda pode pagar.)
  const resumed = attempt === null && payment?.status === 'pending' && payment.method === 'card' ? payment.attemptId : null;
  // Guardada no estado: quando o Pro é aplicado, o resumo zera o upgradePayment, e a espera precisa durar até lá.
  useEffect(() => {
    if (resumed) setAttempt(resumed);
  }, [resumed]);
  const watching = attempt ?? resumed;
  const waiting = watching !== null && !held;
  useEffect(() => setPolling(waiting), [waiting]);

  // Cartão em análise (202): a conta vira Pro quando o aviso do Mercado Pago chega.
  const approvedLater = waiting && sub.data?.plan === 'pro';
  useEffect(() => {
    if (approvedLater) {
      toast.success('Pagamento aprovado. O Pro já está liberado.');
      onDone();
    }
  }, [approvedLater, onDone]);

  // Recusado depois da análise (CodeRabbit PR #50): encerra a espera e volta o formulário com o motivo.
  const rejectedNow = waiting && payment?.status === 'rejected' && payment.attemptId === watching;
  useEffect(() => {
    if (rejectedNow) {
      setRejected(payment?.detail ?? REJECTED_FALLBACK);
      setAttempt(null);
    }
  }, [rejectedNow, payment]);

  return (
    <div className="grid gap-4">
      <p className="text-sm">{upgradeExplanation(quote)}</p>
      {held ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          {held}
        </p>
      ) : !available ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          O pagamento está indisponível agora. Tente de novo em alguns minutos.
        </p>
      ) : waiting ? (
        <p role="status" className="text-sm font-semibold">
          Pagamento em análise… O Pro é liberado assim que o Mercado Pago aprovar.
        </p>
      ) : (
        <>
          {rejected && (
            <p role="alert" className="rounded-[var(--radius-control)] bg-expense-soft px-4 py-3 text-sm font-semibold text-expense">
              {rejected}
            </p>
          )}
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
                let result;
                try {
                  setRejected(null);
                  result = await card.mutateAsync({ method: 'card', cardToken, paymentMethodId, ...(last4 ? { cardLast4: last4 } : {}) });
                } catch (err) {
                  // Pago mas não aplicado, ou outro pagamento da diferença em andamento: o formulário sai, para ninguém
                  // pagar de novo, e fica o aviso da API. Os outros erros voltam ao formulário (ex.: cartão recusado).
                  if (err instanceof ApiError && (err.code === UPGRADE_HELD || err.code === UPGRADE_IN_PROGRESS)) {
                    setHeldByApi(err.message);
                    return;
                  }
                  throw err;
                }
                if (result.status === 'pending') {
                  setAttempt(result.attemptId);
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
