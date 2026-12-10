import type { SubscriptionDTO } from '@fincontrol/shared';
import { useQuery, type Query } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';

export const SUBSCRIPTION_KEY = ['subscription'] as const;

/** Recursos do Pro (P2) que aparecem com cadeado no Essencial (P7). */
export type ProFeature = 'assistant' | 'netWorth' | 'debts' | 'loans' | 'exports';

/** Estado da assinatura (sub-projeto 24). A API é quem barra; isto só desenha. */
// `refetchInterval` como função é avaliada a cada resposta: liga e desliga a consulta na hora, sem esperar um render.
export function useSubscription(opts: { refetchInterval?: number | false | ((query: Query<SubscriptionDTO>) => number | false) } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: SUBSCRIPTION_KEY,
    queryFn: () => api.get<SubscriptionDTO>('/me/subscription'),
    staleTime: 60_000,
    refetchInterval: opts.refetchInterval,
  });
}

/** Cadeado do Pro: só no Essencial. Carregando ou com erro, nada de cadeado (a API continua barrando). */
export function useProLocked(): boolean {
  return useSubscription().data?.plan === 'essential';
}
