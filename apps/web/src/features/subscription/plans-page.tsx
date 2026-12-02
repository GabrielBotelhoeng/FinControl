import { Check } from 'lucide-react';
import { PageHeader } from '../../components/ui/page-header';
import { formatBRL } from '../../lib/format';
import { useSubscription } from './api';
import { APP_PLANS, yearlyPerMonthCents } from './app-plans';

/** Planos dentro do app (sub-projeto 24). O pagamento chega no próximo sub-projeto (Mercado Pago). */
export default function PlansPage() {
  const { data } = useSubscription();
  return (
    <div className="grid gap-6">
      <PageHeader light="Escolha seu" bold="plano" />
      {data?.status === 'trial' && data.trialDaysLeft !== null && (
        <p className="text-muted">
          Você está no teste do Pro: {data.trialDaysLeft === 1 ? 'falta 1 dia' : `faltam ${data.trialDaysLeft} dias`}.
        </p>
      )}
      <ul className="grid gap-4 md:grid-cols-2">
        {APP_PLANS.map((plan) => (
          <li
            key={plan.id}
            aria-labelledby={`plano-${plan.id}`}
            className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel"
          >
            <h2 id={`plano-${plan.id}`} className="font-display text-xl font-bold">
              {plan.name}
            </h2>
            <p className="tabular text-3xl font-extrabold">
              {formatBRL(plan.monthlyCents)} <span className="text-sm font-semibold text-muted">por mês</span>
            </p>
            <p className="text-sm text-muted">
              Ou {formatBRL(plan.yearlyCents)} por ano ({formatBRL(yearlyPerMonthCents(plan))} por mês).
            </p>
            <ul className="grid gap-2">
              {plan.features.map((f) => (
                <li key={f} className="flex items-start gap-2 text-sm">
                  <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={2.25} />
                  {f}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
        A assinatura pelo app chega em breve.
      </p>
    </div>
  );
}
