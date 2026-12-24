import type { BillingCycle, PaidPlan, YearlyUpgradeDTO } from '@fincontrol/shared';
import { Check, LogOut } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Logo } from '../../components/ui/logo';
import { PageHeader } from '../../components/ui/page-header';
import { formatBRL } from '../../lib/format';
import { useAuth } from '../auth/auth-context';
import { useSubscription } from './api';
import { APP_PLANS, yearlyPerMonthCents } from './app-plans';
import { useChangePlan } from './billing-api';
import { Checkout, CycleSwitch } from './checkout';
import { StaleSubscriptionNotice } from './stale-notice';
import { upgradeButtonLabel, upgradeExplanation, YearlyUpgrade } from './yearly-upgrade';

/**
 * Planos e pagamento (sub-projetos 24 e 25). `fullScreen` = conta aguardando pagamento ou bloqueada: sem o menu do
 * app, com o "Sair". Quem já assina no cartão troca de plano aqui (M7).
 */
export default function PlansPage({ fullScreen = false }: { fullScreen?: boolean }) {
  // Desatualizada (a busca falhou): nenhum pagamento novo começa antes de atualizar. O formulário aberto também não envia (checkout.tsx e
  // yearly-upgrade.tsx); só o QR do Pix já gerado continua.
  const { data, isRefetchError: stale } = useSubscription();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const change = useChangePlan();
  // Só a escolha da pessoa vira estado; antes dela, vale o ciclo do resumo. Assim o seletor abre no ciclo atual assim
  // que o resumo chega (sem efeito trocando depois) e nunca desfaz um clique quando o resumo é buscado de novo.
  const [picked, setPicked] = useState<BillingCycle | null>(null);
  const cycle: BillingCycle = picked ?? data?.billingCycle ?? 'monthly';
  const [chosen, setChosen] = useState<PaidPlan | null>(null);
  const billing = data?.billing;
  const switching = billing?.paymentMethod === 'card' && !billing.canceledAt && (data?.status === 'trial' || data?.status === 'active');
  const upgrade = billing?.yearlyUpgrade ?? null;
  // A cotação fica guardada ao abrir o pagamento: quando o Pro é aplicado, o resumo perde o `yearlyUpgrade`, e o fluxo
  // precisa continuar montado até o aviso de sucesso e o redirecionamento (CodeRabbit PR #50).
  const [upgrading, setUpgrading] = useState<YearlyUpgradeDTO | null>(null);

  // Pix sendo gerado, ou pago e ainda sem o plano: nada aqui pode trocar o pagamento nem começar outro.
  const [locked, setLocked] = useState(false);

  function keepCurrent() {
    if (!billing?.paidPlan || !data?.billingCycle) return;
    change.mutate(
      { plan: billing.paidPlan, cycle: data.billingCycle },
      {
        onSuccess: () => {
          toast.success('Pronto: seu plano atual continua.');
          navigate('/perfil');
        },
        onError: (err) => toast.error(err.message),
      },
    );
  }

  function pick(plan: PaidPlan) {
    if (!switching) {
      setChosen(plan);
      return;
    }
    change.mutate(
      { plan, cycle },
      {
        onSuccess: () => {
          // No teste grátis a API troca na hora (não há período pago para esperar); fora dele, só o upgrade é imediato (M7).
          // No Essencial anual, o Pro só é imediato pagando a diferença (sub-projeto 26); o Pro mensal fica agendado (U7).
          toast.success(
            data?.status === 'trial'
              ? 'Pronto: o plano já mudou.'
              : plan === 'pro' && billing?.paidPlan === 'essential' && data?.billingCycle === 'monthly'
                ? 'Pronto: o Pro já está liberado.'
                : 'Pronto: a mudança entra na próxima renovação.',
          );
          navigate('/perfil');
        },
        onError: (err) => toast.error(err.message),
      },
    );
  }

  return (
    <div className="grid gap-6">
      {fullScreen && <Logo />}
      <PageHeader light="Escolha seu" bold="plano" />
      {data?.status === 'incomplete' && (
        <p className="text-muted">7 dias do Pro grátis ao cadastrar o cartão. A primeira cobrança é no 8º dia, e você cancela quando quiser.</p>
      )}
      {data?.status === 'trial' && data.trialDaysLeft !== null && (
        <p className="text-muted">
          Você está no teste do Pro: {data.trialDaysLeft === 1 ? 'falta 1 dia' : `faltam ${data.trialDaysLeft} dias`}.
        </p>
      )}
      <StaleSubscriptionNotice />
      <CycleSwitch value={cycle} onChange={setPicked} disabled={locked} />
      <ul className="grid gap-4 md:grid-cols-2">
        {APP_PLANS.map((plan) => (
          <li
            key={plan.id}
            aria-labelledby={`plano-${plan.id}`}
            className={`flex flex-col gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel ${chosen === plan.id ? 'ring-2 ring-brand' : ''}`}
          >
            <h2 id={`plano-${plan.id}`} className="font-display text-xl font-bold">
              {plan.name}
            </h2>
            <p className="tabular text-3xl font-extrabold">
              {formatBRL(cycle === 'monthly' ? plan.monthlyCents : plan.yearlyCents)}{' '}
              <span className="text-sm font-semibold text-muted">{cycle === 'monthly' ? 'por mês' : 'por ano'}</span>
            </p>
            {cycle === 'yearly' && <p className="text-sm text-muted">{formatBRL(yearlyPerMonthCents(plan))} por mês. Cartão ou Pix.</p>}
            <ul className="grid gap-2">
              {plan.features.map((f) => (
                <li key={f} className="flex items-start gap-2 text-sm">
                  <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={2.25} />
                  {f}
                </li>
              ))}
            </ul>
            {upgrade && plan.id === 'pro' && cycle === 'yearly' ? (
              // Sub-projeto 26 (U8): do Essencial anual para o Pro anual, paga-se só a diferença dos dias que faltam.
              <div className="mt-auto grid gap-2">
                <p className="text-sm text-muted">{upgradeExplanation(upgrade)}</p>
                <Button disabled={stale || locked} onClick={() => setUpgrading(upgrade)}>{upgradeButtonLabel(upgrade)}</Button>
              </div>
            ) : switching && billing?.paidPlan === plan.id && data?.billingCycle === cycle ? (
              billing.pendingPlan || billing.pendingCycle ? (
                // Há troca agendada: pedir o plano e o ciclo de hoje desfaz o agendamento na API (M7, CodeRabbit 12).
                // Vale mesmo com a assinatura desatualizada: não cobra nada, e a API confere.
                <Button className="mt-auto" variant="secondary" disabled={locked} loading={change.isPending} onClick={keepCurrent}>
                  Manter meu plano atual
                </Button>
              ) : (
                // O plano e o ciclo de hoje: nada a mudar (QA, obs. d). O outro ciclo do mesmo plano é uma mudança (M7).
                <Button className="mt-auto" variant="secondary" disabled>
                  Seu plano
                </Button>
              )
            ) : (
              <Button className="mt-auto" disabled={stale || locked} loading={change.isPending && change.variables?.plan === plan.id} onClick={() => pick(plan.id)}>
                {switching ? `Mudar para o ${plan.name}` : `Escolher ${plan.name}`}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {upgrading && (
        <section aria-label="Pagamento da diferença" className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel">
          <h2 className="font-display text-lg font-bold">Pagamento da diferença para o Pro</h2>
          <YearlyUpgrade quote={upgrading} onDone={() => navigate('/perfil')} onLock={setLocked} />
        </section>
      )}
      {chosen && !switching && (
        <section aria-label="Pagamento" className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel">
          <h2 className="font-display text-lg font-bold">Pagamento do {APP_PLANS.find((p) => p.id === chosen)!.name}</h2>
          <Checkout
            key={`${chosen}-${cycle}`}
            plan={chosen}
            cycle={cycle}
            onLock={setLocked}
            fullScreen={fullScreen}
            onDone={() => {
              // Pago: o formulário fecha mesmo se esta tela continuar (a assinatura nova ainda não chegou).
              setChosen(null);
              navigate('/', { replace: true });
            }}
          />
        </section>
      )}
      {fullScreen && (
        <Button variant="ghost" className="self-center" onClick={() => void signOut()}>
          <LogOut aria-hidden className="h-4 w-4" strokeWidth={1.75} />
          Sair
        </Button>
      )}
    </div>
  );
}
