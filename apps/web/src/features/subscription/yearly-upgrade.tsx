import { todayInSaoPaulo, UPGRADE_ATTEMPT_CHANGED, UPGRADE_HELD, UPGRADE_IN_PROGRESS, type SubscriptionDTO, type YearlyUpgradeDTO } from '@fincontrol/shared';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api-client';
import { formatBRL, formatDate } from '../../lib/format';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { STALE_PAYMENT, useSubscription } from './api';
import { usePixLock, useUpgradeCard, type PixLock } from './billing-api';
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
/**
 * A cada 5 s enquanto há uma tentativa de cartão aberta: a acompanhada (`watched`) ou a pendente que veio no resumo.
 * Para quando a conta vira Pro, ou quando essa mesma tentativa é recusada ou retida.
 */
function upgradePollMs(data: SubscriptionDTO | undefined, watched: string | null): number | false {
  const p = data?.billing?.upgradePayment;
  const target = watched ?? (p?.status === 'pending' && p.method === 'card' ? p.attemptId : null);
  if (!target || data?.plan === 'pro') return false;
  if (p && p.attemptId === target && (p.status === 'rejected' || p.status === 'held')) return false;
  return 5_000;
}

const HELD_FALLBACK ='Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.';
const REJECTED_FALLBACK = 'Cartão recusado. Confira os dados ou use outro cartão.';

export function YearlyUpgrade({ quote, onDone, onLock }: { quote: YearlyUpgradeDTO; onDone: () => void; onLock?: PixLock }) {
  const [locked, lock] = usePixLock(onLock);
  const [method, setMethod] = useState<Method>('card');
  // A tentativa do cartão em análise (202): só o status dessa tentativa (attemptId) encerra a espera.
  const [attempt, setAttempt] = useState<string | null>(null);
  const [heldByApi, setHeldByApi] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const card = useUpgradeCard();
  // Enquanto a tentativa retomável não se resolve, o resumo continua sendo consultado; guardada no estado porque, quando o
  // pagamento é aplicado, o resumo zera o upgradePayment (4a revisão do PR #50).
  const [followed, setFollowed] = useState<string | null>(null);
  // Avaliada a cada resposta, com o dado novo: começa e para na hora certa, sem esperar um efeito (CI do PR #50).
  const sub = useSubscription({ refetchInterval: (query) => upgradePollMs(query.state.data, attempt ?? followed) });
  const available = sub.data?.billing?.available === true && ensureMercadoPago();
  const payment = sub.data?.billing?.upgradePayment ?? null;
  // Pago mas não aplicado: vale também ao abrir a tela; o upgrade fica bloqueado até o acerto manual.
  const held = heldByApi ?? (payment?.status === 'held' ? (payment.detail ?? HELD_FALLBACK) : null);
  // Ao reabrir com um cartão ainda em análise, retoma a espera dessa tentativa, sem o formulário. (Um Pix em aberto
  // não entra aqui: gerar o QR de novo devolve a mesma order, e a pessoa ainda pode pagar.)
  const resumed = attempt === null && payment?.status === 'pending' && payment.method === 'card' && !payment.resumable ? payment.attemptId : null;
  // Guardada no estado: quando o Pro é aplicado, o resumo zera o upgradePayment, e a espera precisa durar até lá.
  useEffect(() => {
    if (resumed) setAttempt(resumed);
  }, [resumed]);
  const watching = attempt ?? resumed;
  const waiting = watching !== null && !held;
  // Tentativa no cartão que caiu antes de criar o pagamento no Mercado Pago (CodeRabbit PR #50, 3a rodada): "Tentar de
  // novo" pede o cartão outra vez (o token é de uso único) e reenvia com a MESMA tentativa, sem criar outra.
  const resumable = !waiting && payment?.status === 'pending' && payment.method === 'card' && payment.resumable ? payment.attemptId : null;
  const [retrying, setRetrying] = useState(false);
  const [attemptChanged, setAttemptChanged] = useState<string | null>(null);
  useEffect(() => {
    if (resumable) setFollowed(resumable);
  }, [resumable]);
  const following = followed !== null && !waiting && !held;
  // Recusada: para de consultar, mostra o motivo e deixa o formulário para tentar de novo.
  const followedRejected = following && payment?.status === 'rejected' && payment.attemptId === followed;
  useEffect(() => {
    if (followedRejected) {
      setRejected(payment?.detail ?? REJECTED_FALLBACK);
      setFollowed(null);
    }
  }, [followedRejected, payment]);
  const appliedLater = following && sub.data?.plan === 'pro';
  useEffect(() => {
    if (appliedLater) {
      toast.success('Pagamento aprovado. O Pro já está liberado.');
      onDone();
    }
  }, [appliedLater, onDone]);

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
      {attemptChanged && !held && (
        <p role="alert" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          {attemptChanged}
        </p>
      )}
      {held ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          {held}
        </p>
      ) : !available && !locked ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          O pagamento está indisponível agora. Tente de novo em alguns minutos.
        </p>
      ) : waiting ? (
        <p role="status" className="text-sm font-semibold">
          Pagamento em análise… O Pro é liberado assim que o Mercado Pago aprovar.
        </p>
      ) : resumable && !retrying ? (
        <div className="grid gap-3">
          <p role="status" className="text-sm font-semibold">
            Ainda não recebemos a confirmação do seu pagamento. Se quiser, tente de novo: usamos a mesma tentativa, sem cobrar duas vezes.
          </p>
          <Button className="justify-self-start" onClick={() => setRetrying(true)}>
            Tentar de novo
          </Button>
        </div>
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
                disabled={locked}
                onClick={() => setMethod(m)}
                className="rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60 aria-selected:bg-brand aria-selected:text-brand-fg"
              >
                {m === 'card' ? 'Cartão' : 'Pix'}
              </button>
            ))}
          </div>
          {method === 'card' ? (
            <CardForm
              amountCents={quote.amountCents}
              onToken={async (cardToken, last4, paymentMethodId) => {
                // O formulário continua aberto, com o que a pessoa digitou.
                if (sub.isRefetchError) throw new Error(STALE_PAYMENT);
                let result;
                try {
                  setRejected(null);
                  setAttemptChanged(null);
                  result = await card.mutateAsync({
                    method: 'card',
                    cardToken,
                    paymentMethodId,
                    ...(last4 ? { cardLast4: last4 } : {}),
                    ...(resumable ? { attemptId: resumable } : {}),
                  });
                } catch (err) {
                  // A tentativa mudou desde que a tela abriu: mostra o aviso e busca o resumo de novo.
                  if (err instanceof ApiError && err.code === UPGRADE_ATTEMPT_CHANGED) {
                    setAttemptChanged(err.message);
                    setRetrying(false);
                    void sub.refetch();
                    return;
                  }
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
            <UpgradePixCharge amountCents={quote.amountCents} onPaid={onDone} onLock={lock} />
          )}
        </>
      )}
    </div>
  );
}
