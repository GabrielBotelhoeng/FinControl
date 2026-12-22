import type { SubscriptionDTO } from '@fincontrol/shared';
import { useQuery, type Query, type QueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';

export const SUBSCRIPTION_KEY = ['subscription'] as const;

/** Recursos do Pro (P2) que aparecem com cadeado no Essencial (P7). */
export type ProFeature = 'assistant' | 'netWorth' | 'debts' | 'loans' | 'exports';

const askedAt = new WeakMap<QueryClient, number>();

/** Quando foi pedida a última resposta da assinatura (plan-memory.ts). A hora da chegada não serve: a lenta parece nova. */
export const subscriptionAskedAt = (client: QueryClient): number => askedAt.get(client) ?? 0;

/** Uma busca cancelada que chega atrasada não faz a resposta atual parecer mais velha: fica a hora mais nova. */
export function subscriptionAnswered(client: QueryClient, at: number): void {
  askedAt.set(client, Math.max(at, subscriptionAskedAt(client)));
}

/** Estado da assinatura (sub-projeto 24). A API é quem barra; isto só desenha. */
// `refetchInterval` como função é avaliada a cada resposta: liga e desliga a consulta na hora, sem esperar um render.
export function useSubscription(opts: { refetchInterval?: number | false | ((query: Query<SubscriptionDTO>) => number | false) } = {}) {
  const api = useApi();
  return useQuery({
    queryKey: SUBSCRIPTION_KEY,
    queryFn: async ({ client }) => {
      const now = Date.now();
      const subscription = await api.get<SubscriptionDTO>('/me/subscription');
      subscriptionAnswered(client, now);
      return subscription;
    },
    staleTime: 60_000,
    refetchInterval: opts.refetchInterval,
  });
}

/** Cadeado do Pro: só no Essencial. Carregando ou com erro, nada de cadeado (a API continua barrando). */
export function useProLocked(): boolean {
  return useSubscription().data?.plan === 'essential';
}
