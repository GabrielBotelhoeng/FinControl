import { PLAN_PRICES_CENTS, type BillingCycle, type PaidPlan } from '@fincontrol/shared';
import { useState } from 'react';
import { Segmented } from '../../components/ui/segmented';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { STALE_PAYMENT, useSubscription } from './api';
import { usePixLock, useSubscribe, type PixLock } from './billing-api';
import { CardTabForm } from './card-form';
import { PixCharge } from './pix-charge';

type Method = 'card' | 'pix';

type CheckoutProps = {
  plan: PaidPlan;
  cycle: BillingCycle;
  onDone: () => void;
  onLock?: PixLock;
  /** Conta nova ou bloqueada: a tela inteira sai quando o plano chega (ver `PixFlow`). */
  fullScreen?: boolean;
};

/** Pagamento do plano escolhido: cartão (mensal ou anual, M3) ou Pix (só anual, M4). */
export function Checkout({ plan, cycle, onDone, onLock, fullScreen }: CheckoutProps) {
  // Com um Pix que pode já estar pago, ir para o cartão abriria um segundo pagamento.
  const [locked, lock] = usePixLock(onLock);
  const sub = useSubscription();
  const subscribe = useSubscribe();
  const [method, setMethod] = useState<Method>('card');
  const available = sub.data?.billing?.available === true && ensureMercadoPago();
  const showPix = cycle === 'yearly';
  const current: Method = showPix ? method : 'card';

  if (!available && !locked) {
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
              disabled={locked}
              onClick={() => setMethod(m)}
              className="rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60 aria-selected:bg-brand aria-selected:text-brand-fg"
            >
              {m === 'card' ? 'Cartão' : 'Pix'}
            </button>
          ))}
        </div>
      )}
      <CardTabForm
        active={current === 'card'}
        amountCents={PLAN_PRICES_CENTS[plan][cycle]}
        onToken={async (cardToken, last4) => {
          // O formulário continua aberto, com o que a pessoa digitou.
          if (sub.isRefetchError) throw new Error(STALE_PAYMENT);
          await subscribe.mutateAsync({ plan, cycle, cardToken, ...(last4 ? { cardLast4: last4 } : {}) });
          onDone();
        }}
      />
      {current === 'pix' && <PixCharge plan={plan} onPaid={onDone} onLock={lock} fullScreen={fullScreen} />}
    </div>
  );
}

export function CycleSwitch({ value, onChange, disabled }: { value: BillingCycle; onChange: (c: BillingCycle) => void; disabled?: boolean }) {
  return (
    <Segmented
      label="Cobrança"
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: 'monthly', label: 'Mensal' },
        { value: 'yearly', label: 'Anual' },
      ]}
    />
  );
}
