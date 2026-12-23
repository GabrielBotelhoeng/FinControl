import { PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '@fincontrol/shared';
import { useState } from 'react';
import { Segmented } from '../../components/ui/segmented';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { STALE_PAYMENT, useSubscription } from './api';
import { useSubscribe } from './billing-api';
import { CardForm } from './card-form';
import { PixCharge } from './pix-charge';

type Method = 'card' | 'pix';

/** Pagamento do plano escolhido: cartão (mensal ou anual, M3) ou Pix (só anual, M4). */
export function Checkout({ plan, cycle, onDone }: { plan: PaidPlan; cycle: BillingCycle; onDone: () => void }) {
  const sub = useSubscription();
  const subscribe = useSubscribe();
  const [method, setMethod] = useState<Method>('card');
  const available = sub.data?.billing?.available === true && ensureMercadoPago();
  const showPix = cycle === 'yearly';
  const current: Method = showPix ? method : 'card';

  if (!available) {
    return (
      <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
        O pagamento está indisponível agora. Tente de novo em alguns minutos.
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      {showPix && (
        <div role="tablist" aria-label="Forma de pagamento" className="flex gap-2">
          {(['card', 'pix'] as const).map((m) => (
            <button
              key={m}
              role="tab"
              type="button"
              aria-selected={current === m}
              onClick={() => setMethod(m)}
              className="rounded-full px-4 py-2 text-sm font-semibold aria-selected:bg-brand aria-selected:text-brand-fg"
            >
              {m === 'card' ? 'Cartão' : 'Pix'}
            </button>
          ))}
        </div>
      )}
      {current === 'card' ? (
        <CardForm
          amountCents={PLAN_PRICES_CENTS[plan][cycle]}
          onToken={async (cardToken, last4) => {
            // O formulário continua aberto, com o que a pessoa digitou.
            if (sub.isRefetchError) throw new Error(STALE_PAYMENT);
            await subscribe.mutateAsync({ plan, cycle, cardToken, ...(last4 ? { cardLast4: last4 } : {}) });
            onDone();
          }}
        />
      ) : (
        <PixCharge plan={plan} onPaid={onDone} />
      )}
    </div>
  );
}

export function CycleSwitch({ value, onChange }: { value: BillingCycle; onChange: (c: BillingCycle) => void }) {
  return (
    <Segmented
      label="Cobrança"
      value={value}
      onChange={onChange}
      options={[
        { value: 'monthly', label: 'Mensal' },
        { value: 'yearly', label: 'Anual' },
      ]}
    />
  );
}
