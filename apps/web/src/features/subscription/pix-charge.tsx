import type { PaidPlan, PixChargeDTO } from '@fincontrol/shared';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { formatBRL } from '../../lib/format';
import { useSubscription } from './api';
import { APP_PLANS } from './app-plans';
import { usePix } from './billing-api';

/** M4: Pix do anual. O QR code vem da API; o estado só muda com o aviso, então a tela pergunta a cada 5 s. */
export function PixCharge({ plan, onPaid }: { plan: PaidPlan; onPaid: () => void }) {
  const pix = usePix();
  const [charge, setCharge] = useState<PixChargeDTO | null>(null);
  const sub = useSubscription({ refetchInterval: charge ? 5_000 : false });
  // Confirmado pela order deste QR (a API só a expõe depois de aprovada e aplicada), não pelo plano: na renovação
  // antecipada para outro plano, o plano pago só troca no fim do período, e o ano já pago tem outra order.
  const paid = charge !== null && sub.data?.billing?.paidPixOrderId === charge.orderId;

  useEffect(() => {
    if (charge && paid) {
      toast.success('Pagamento recebido. Bem-vindo ao FinControl!');
      onPaid();
    }
  }, [charge, paid, onPaid]);

  const price = APP_PLANS.find((p) => p.id === plan)!.yearlyCents;

  if (!charge) {
    return (
      <div className="grid gap-3">
        <p className="text-sm text-muted">Pagamento único de {formatBRL(price)} por um ano. O Pix não renova sozinho: avisamos 7 dias antes do fim.</p>
        <Button loading={pix.isPending} onClick={() => pix.mutate(plan, { onSuccess: setCharge, onError: (err) => toast.error(err.message) })}>
          Gerar QR code do Pix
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
        Esperando o pagamento… O código vale por 30 minutos.
      </p>
    </div>
  );
}
