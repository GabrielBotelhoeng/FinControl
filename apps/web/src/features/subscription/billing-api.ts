import type { BillingCycle, CardInput, PaidPlan, PixChargeDTO, SubscribeInput, SubscriptionDTO } from '@fincontrol/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';
import { SUBSCRIPTION_KEY } from './api';

/** As rotas de cobrança devolvem o resumo novo: o cache troca e a tela muda sem recarregar. */
function useBillingMutation<T>(fn: (input: T) => Promise<SubscriptionDTO>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    // Uma busca da assinatura ainda em andamento traria o resumo de antes e apagaria este (como em profile/api.ts).
    onSuccess: async (sub) => {
      await qc.cancelQueries({ queryKey: SUBSCRIPTION_KEY });
      qc.setQueryData(SUBSCRIPTION_KEY, sub);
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

export function usePix() {
  const api = useApi();
  return useMutation({ mutationFn: (plan: PaidPlan) => api.post<PixChargeDTO>('/billing/pix', { plan }) });
}
