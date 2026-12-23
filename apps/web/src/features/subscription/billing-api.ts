import type {
  BillingCycle,
  CardInput,
  CardUpgradeDTO,
  PaidPlan,
  PixChargeDTO,
  PixPaidDTO,
  SubscribeInput,
  SubscriptionDTO,
  UpgradeInput,
  UpgradePixDTO,
} from '@fincontrol/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useApi } from '../../lib/api-context';
import { useAuth } from '../auth/auth-context';
import { SUBSCRIPTION_KEY, subscriptionAnswered } from './api';

/** As rotas de cobrança devolvem o resumo novo: o cache troca e a tela muda sem recarregar. */
function useBillingMutation<T>(fn: (input: T) => Promise<SubscriptionDTO>) {
  const qc = useQueryClient();
  const { currentUserId } = useAuth();
  return useMutation({
    mutationFn: fn,
    onMutate: () => ({ userId: currentUserId(), askedAt: Date.now() }),
    // Uma busca da assinatura ainda em andamento traria o resumo de antes e apagaria este (como em profile/api.ts).
    onSuccess: async (sub, _input, asked) => {
      await qc.cancelQueries({ queryKey: SUBSCRIPTION_KEY });
      // A conta mudou com a cobrança no ar: o resumo é da anterior. Nada dele entra no cache, e a conta atual busca o seu.
      if (currentUserId() !== asked.userId) {
        void qc.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
        return;
      }
      // Antes de trocar o cache: o AppShell usa a conta e a hora do pedido para atualizar a lembrança do plano (plan-memory.ts).
      if (subscriptionAnswered(qc, asked)) qc.setQueryData(SUBSCRIPTION_KEY, sub);
      // Uma consulta pedida depois já respondeu: não dá para saber qual das duas vale, então a assinatura é buscada de novo.
      else await qc.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    },
  });
}

export function useSubscribe() {
  const api = useApi();
  return useBillingMutation((input: SubscribeInput) => api.post<SubscriptionDTO>('/billing/subscribe', input));
}

export function useChangePlan() {
  const api = useApi();
  return useBillingMutation((input: { plan: PaidPlan; cycle: BillingCycle }) => api.post<SubscriptionDTO>('/billing/change', input));
}

export function useCancelSubscription() {
  const api = useApi();
  return useBillingMutation((_: void) => api.post<SubscriptionDTO>('/billing/cancel'));
}

export function useChangeCard() {
  const api = useApi();
  return useBillingMutation((input: CardInput) => api.post<SubscriptionDTO>('/billing/card', input));
}

/** Recebe `true` enquanto trocar de plano, de ciclo ou de forma de pagamento perderia um Pix que pode já estar pago. */
export type PixLock = (locked: boolean) => void;

/** A trava do Pix nesta tela, repassada também a quem a abriu. */
export function usePixLock(onLock?: PixLock): [boolean, PixLock] {
  const [locked, setLocked] = useState(false);
  const lock = useCallback<PixLock>(
    (value) => {
      setLocked(value);
      onLock?.(value);
    },
    [onLock],
  );
  return [locked, lock];
}

/** M4: QR do Pix anual. Se a order já está paga, a API responde `{ status }`, sem QR: a assinatura é buscada de novo. */
export function usePix() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (plan: PaidPlan) => api.post<PixChargeDTO | PixPaidDTO>('/billing/pix', { plan }),
    onSuccess: async (result) => {
      if ('status' in result) await qc.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    },
  });
}

/**
 * Sub-projeto 26 (U2): QR do Pix da diferença do upgrade Essencial anual → Pro anual. Se o pagamento anterior já tinha
 * sido pago e o aviso não chegou, a API aplica o Pro na hora e responde `{ status: 'approved' }`, sem QR.
 */
export function useUpgradePix() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (_: void) => api.post<UpgradePixDTO | CardUpgradeDTO>('/billing/upgrade', { method: 'pix' }),
    onSuccess: async (result) => {
      if ('status' in result) await qc.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    },
  });
}

/** Sub-projeto 26 (U2): a diferença no cartão, pagamento avulso. `approved` já é Pro; `pending` vira Pro com o aviso. */
export function useUpgradeCard() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Extract<UpgradeInput, { method: 'card' }>) => api.post<CardUpgradeDTO>('/billing/upgrade', input),
    onSuccess: async (result) => {
      if (result.status === 'approved') await qc.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    },
  });
}
