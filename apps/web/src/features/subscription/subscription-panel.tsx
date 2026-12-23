import { PLAN_PRICES_CENTS, todayInSaoPaulo, type SubscriptionDTO, type YearlyUpgradeDTO } from '@fincontrol/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { Panel } from '../../components/ui/panel';
import { formatDate } from '../../lib/format';
import { ensureMercadoPago } from '../../lib/mercadopago';
import { useSubscription } from './api';
import { useCancelSubscription, useChangeCard } from './billing-api';
import { formatDayMonth } from './blocked-screen';
import { CardForm } from './card-form';
import { StaleSubscriptionNotice } from './stale-notice';
import { upgradeButtonLabel, upgradeExplanation, YearlyUpgrade } from './yearly-upgrade';

const PLAN = { essential: 'Essencial', pro: 'Pro' } as const;
const CYCLE = { monthly: 'mensal', yearly: 'anual' } as const;

/**
 * Fim do período no Perfil: com o ano no anual ou quando a data cai em outro ano ("08/06" sozinho, num plano anual,
 * parece este ano; mesma regra do E-008 no Pix). No mensal do mesmo ano, só o dia e o mês.
 */
function periodDate(iso: string, yearly: boolean): string {
  const day = todayInSaoPaulo(new Date(iso));
  return yearly || day.slice(0, 4) !== todayInSaoPaulo().slice(0, 4) ? formatDate(day) : formatDayMonth(iso);
}

function title(sub: SubscriptionDTO): string {
  const paid = sub.billing?.paidPlan;
  if (sub.status === 'courtesy') return 'Pro de cortesia';
  if (!paid) return 'Sem plano';
  return `${PLAN[paid]} ${CYCLE[sub.billingCycle ?? 'monthly']}`;
}

/** Perfil → Assinatura (M8): plano, próxima cobrança, cartão, trocar plano, trocar cartão e cancelar. */
export function SubscriptionPanel() {
  const { data: sub, isRefetchError: stale } = useSubscription();
  const cancel = useCancelSubscription();
  const changeCard = useChangeCard();
  const [confirm, setConfirm] = useState(false);
  const [newCard, setNewCard] = useState(false);
  // A cotação fica guardada ao abrir a janela: quando o Pro é aplicado, o resumo perde o `yearlyUpgrade`, e o fluxo
  // precisa continuar montado até o aviso de sucesso (CodeRabbit PR #50).
  const [upgrading, setUpgrading] = useState<YearlyUpgradeDTO | null>(null);
  if (!sub?.enforced || !sub.billing) return null;
  const b = sub.billing;
  // No teste ainda não há período pago: o acesso vai até o fim do teste (E-009).
  const accessEndIso = b.currentPeriodEnd ?? (sub.status === 'trial' ? sub.trialEndsAt : null);
  const end = accessEndIso ? periodDate(accessEndIso, sub.billingCycle === 'yearly') : null;
  const card = b.paymentMethod === 'card';
  const live = card && !b.canceledAt && (sub.status === 'trial' || sub.status === 'active');

  return (
    <Panel className="grid gap-4 p-6">
      <div>
        <h2 className="font-semibold">Assinatura</h2>
        <p className="text-lg font-bold">{title(sub)}</p>
        {sub.status === 'trial' && sub.trialEndsAt && card && !b.canceledAt && (
          <p className="text-sm text-muted">Teste até {formatDayMonth(sub.trialEndsAt)}; a primeira cobrança é nesse dia.</p>
        )}
        {live && sub.status === 'active' && end && <p className="text-sm text-muted">Próxima cobrança em {end}.</p>}
        {card && b.cardLast4 && <p className="text-sm text-muted">Cartão final {b.cardLast4}.</p>}
        {(b.pendingPlan || b.pendingCycle) && (
          <p className="text-sm text-muted">
            Na renovação: {PLAN[b.pendingPlan ?? b.paidPlan ?? 'essential']} {CYCLE[b.pendingCycle ?? sub.billingCycle ?? 'monthly']}.
          </p>
        )}
        {b.canceledAt && end && <p className="text-sm font-semibold">Assinatura cancelada. Seu acesso vai até {end}.</p>}
        {/* Com o ano: o Pix vale um ano, e "03/12" sozinho parece "vence hoje" (E-008). */}
        {b.paymentMethod === 'pix' && b.currentPeriodEnd && (
          <p className="text-sm text-muted">Pago no Pix. Vence em {formatDate(todayInSaoPaulo(new Date(b.currentPeriodEnd)))}.</p>
        )}
      </div>
      <StaleSubscriptionNotice />
      {b.upgradePayment?.status === 'held' && (
        // Pago mas o Pro não foi aplicado: o aviso aparece mesmo sem cotação (o upgrade fica bloqueado até o acerto).
        <p role="alert" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          {b.upgradePayment.detail ?? 'Recebemos o pagamento, mas não foi possível aplicar o Pro agora. Vamos acertar e avisar você.'}
        </p>
      )}
      {b.yearlyUpgrade && b.upgradePayment?.status !== 'held' && (
        // Sub-projeto 26 (U8): do Essencial anual para o Pro anual, paga-se só a diferença dos dias que faltam.
        <div className="grid gap-2">
          <p className="text-sm text-muted">{upgradeExplanation(b.yearlyUpgrade)}</p>
          <Button className="justify-self-start" disabled={stale} onClick={() => setUpgrading(b.yearlyUpgrade)}>
            {upgradeButtonLabel(b.yearlyUpgrade)}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {/* No Pix, pagar o próximo ano só a 7 dias do fim, junto com a faixa (M4). */}
        {(b.paymentMethod !== 'pix' || b.pixRenewalDue) && (
          <Link to="/planos" className="inline-flex h-10 items-center rounded-full border border-border px-4 text-sm font-semibold">
            {b.paymentMethod === 'pix' ? 'Pagar o próximo ano' : 'Trocar plano'}
          </Link>
        )}
        {live && (
          <>
            <Button variant="secondary" onClick={() => setNewCard(true)}>
              Trocar cartão
            </Button>
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Cancelar assinatura
            </Button>
          </>
        )}
      </div>
      {upgrading && (
        <Dialog open onOpenChange={(o) => !o && setUpgrading(null)} title="Mudar para o Pro anual" description="Pague a diferença no cartão ou no Pix.">
          <div className="grid gap-4">
            {/* O aviso do painel fica atrás da janela. */}
            <StaleSubscriptionNotice />
            <YearlyUpgrade quote={upgrading} onDone={() => setUpgrading(null)} />
          </div>
        </Dialog>
      )}
      {confirm && (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirm(false)}
          title="Cancelar a assinatura?"
          description={`Você não será mais cobrado. O acesso continua até ${end ?? 'o fim do período'}.`}
        >
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={cancel.isPending}
              onClick={() =>
                cancel.mutate(undefined, {
                  onSuccess: () => {
                    setConfirm(false);
                    toast.success('Assinatura cancelada.');
                  },
                  onError: (err) => toast.error(err.message),
                })
              }
            >
              Sim, cancelar
            </Button>
          </div>
        </Dialog>
      )}
      {newCard && ensureMercadoPago() && (
        <Dialog open onOpenChange={(o) => !o && setNewCard(false)} title="Trocar o cartão" description="As próximas cobranças vão para o cartão novo.">
          <CardForm
            submitLabel="Salvar cartão"
            amountCents={PLAN_PRICES_CENTS[b.paidPlan ?? 'pro'][sub.billingCycle ?? 'monthly']}
            onToken={async (cardToken, last4) => {
              await changeCard.mutateAsync({ cardToken, ...(last4 ? { cardLast4: last4 } : {}) });
              setNewCard(false);
              toast.success('Cartão trocado.');
            }}
          />
        </Dialog>
      )}
    </Panel>
  );
}
