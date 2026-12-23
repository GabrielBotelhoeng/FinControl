import type { CardUpgradeDTO, PaidPlan, PixChargeDTO, SubscriptionDTO } from '@fincontrol/shared';
import type { UseMutationResult } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { formatBRL } from '../../lib/format';
import { useSubscription } from './api';
import { APP_PLANS } from './app-plans';
import { usePix, useUpgradePix } from './billing-api';

const hourMinute = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
const timeInSaoPaulo = (iso: string) => hourMinute.format(new Date(iso));
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Depois do vencimento, ainda confere o resumo por 5 minutos (o aviso de um Pix pago no último minuto pode atrasar). */
const GRACE_MS = 5 * 60_000;

const PAID_PENDING = 'Recebemos seu pagamento. O plano será liberado em instantes; não precisa pagar de novo.';

type PixFlowProps<T> = {
  intro: ReactNode;
  /** A API pode responder `{ status }` em vez do QR: já pago (`approved`), ou pago e ainda por aplicar (`pending`). */
  request: UseMutationResult<PixChargeDTO | CardUpgradeDTO, Error, T>;
  input: T;
  /** Quando o pagamento deste QR já foi aplicado, lido no resumo perguntado a cada 5 s. */
  isPaid: (sub: SubscriptionDTO, charge: PixChargeDTO) => boolean;
  paidMessage: string;
  onPaid: () => void;
};

/** O QR code vem da API; o estado só muda com o aviso do Mercado Pago, então a tela pergunta a cada 5 s. */
function PixFlow<T>({ intro, request, input, isPaid, paidMessage, onPaid }: PixFlowProps<T>) {
  const [charge, setCharge] = useState<PixChargeDTO | null>(null);
  // open: QR válido. grace: venceu, mas um Pix pago no último minuto ainda pode chegar, então segue conferindo.
  // expired: só "venceu", sem consultar mais.
  const [phase, setPhase] = useState<'open' | 'grace' | 'expired'>('open');
  const sub = useSubscription({ refetchInterval: charge && phase !== 'expired' ? 5_000 : false });
  const paid = charge !== null && sub.data !== undefined && isPaid(sub.data, charge);

  // O prazo é o da API (um QR reaproveitado vence antes dos 30 minutos de um novo).
  useEffect(() => {
    if (!charge) return;
    const now = Date.now();
    const expiresAt = new Date(charge.expiresAt).getTime();
    const next = (): 'open' | 'grace' | 'expired' => {
      const t = Date.now();
      return t < expiresAt ? 'open' : t < expiresAt + GRACE_MS ? 'grace' : 'expired';
    };
    setPhase(next());
    const timers = [expiresAt - now, expiresAt + GRACE_MS - now]
      // O setTimeout estoura acima de ~24,8 dias e dispararia na hora; um prazo tão longo nem precisa de aviso.
      .filter((ms) => ms > 0 && ms <= MAX_TIMEOUT_MS)
      .map((ms) => setTimeout(() => setPhase(next()), ms));
    return () => timers.forEach(clearTimeout);
  }, [charge]);

  const generate = () =>
    request.mutate(input, {
      onSuccess: (c) => {
        if ('status' in c) {
          toast.success(c.status === 'approved' ? paidMessage : PAID_PENDING);
          onPaid();
          return;
        }
        setPhase('open');
        setCharge(c);
      },
      onError: (err) => toast.error(err.message),
    });

  useEffect(() => {
    if (paid) {
      toast.success(paidMessage);
      onPaid();
    }
  }, [paid, paidMessage, onPaid]);

  if (!charge) {
    return (
      <div className="grid gap-3">
        <p className="text-sm text-muted">{intro}</p>
        <Button disabled={sub.isRefetchError} loading={request.isPending} onClick={generate}>
          Gerar QR code do Pix
        </Button>
      </div>
    );
  }

  if (phase !== 'open' && !paid) {
    return (
      <div className="grid justify-items-center gap-3 text-center">
        <p role="status" className="text-sm font-semibold">
          {phase === 'grace' ? 'Este código venceu. Se você já pagou, ainda estamos conferindo.' : 'Este código venceu.'}
        </p>
        <Button disabled={sub.isRefetchError} loading={request.isPending} onClick={generate}>
          Gerar outro
        </Button>
      </div>
    );
  }

  return (
    <div className="grid justify-items-center gap-4 text-center">
      <img alt="QR code do Pix" src={`data:image/png;base64,${charge.qrCodeBase64}`} className="h-56 w-56 rounded-[var(--radius-control)] bg-white p-2" />
      <label className="grid w-full gap-1 text-left text-sm font-medium">
        Pix copia e cola
        <div className="flex gap-2">
          <input readOnly value={charge.qrCode} className="min-w-0 flex-1 truncate rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2 text-xs" />
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(charge.qrCode).then(
                () => toast.success('Código copiado.'),
                () => toast.error('Não foi possível copiar.'),
              )
            }
          >
            <Copy aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Copiar
          </Button>
        </div>
      </label>
      <p role="status" className="text-sm font-semibold">
        Esperando o pagamento… O código vale até {timeInSaoPaulo(charge.expiresAt)}.
      </p>
    </div>
  );
}

// Confirmado pela order deste QR (a API só a expõe depois de aprovada e aplicada), não pelo plano: na renovação
// antecipada para outro plano, o plano pago só troca no fim do período, e o ano já pago tem outra order.
const orderApplied = (sub: SubscriptionDTO, charge: PixChargeDTO) => sub.billing?.paidPixOrderId === charge.orderId;

/** M4: Pix do anual. */
export function PixCharge({ plan, onPaid }: { plan: PaidPlan; onPaid: () => void }) {
  const pix = usePix();
  const price = APP_PLANS.find((p) => p.id === plan)!.yearlyCents;
  return (
    <PixFlow
      intro={`Pagamento único de ${formatBRL(price)} por um ano. O Pix não renova sozinho: avisamos 7 dias antes do fim.`}
      request={pix}
      input={plan}
      isPaid={orderApplied}
      paidMessage="Pagamento recebido. Bem-vindo ao FinControl!"
      onPaid={onPaid}
    />
  );
}

// Antes de pagar a diferença a conta é Essencial, e só vira Pro com este pagamento (U3 e U4).
const nowPro = (sub: SubscriptionDTO) => sub.plan === 'pro';

/** Sub-projeto 26 (U2): Pix da diferença do upgrade do Essencial anual para o Pro anual. */
export function UpgradePixCharge({ amountCents, onPaid }: { amountCents: number; onPaid: () => void }) {
  const pix = useUpgradePix();
  return (
    <PixFlow
      intro={`Pagamento único de ${formatBRL(amountCents)}. O Pro é liberado assim que o Pix for aprovado.`}
      request={pix}
      input={undefined}
      isPaid={nowPro}
      paidMessage="Pagamento recebido. O Pro já está liberado."
      onPaid={onPaid}
    />
  );
}
