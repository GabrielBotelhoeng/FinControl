import type { SubscriptionDTO } from '@fincontrol/shared';
import { useQuery, type Query, type QueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/api-context';
import { useAuth } from '../auth/auth-context';

export const SUBSCRIPTION_KEY = ['subscription'] as const;

/** Recursos do Pro (P2) que aparecem com cadeado no Essencial (P7). */
export type ProFeature = 'assistant' | 'netWorth' | 'debts' | 'loans' | 'exports';

type Answer = { userId: string | undefined; askedAt: number };
const answers = new WeakMap<QueryClient, Answer>();

/**
 * Quem pediu a última resposta da assinatura, e quando (plan-memory.ts). A hora da chegada não serve: a lenta parece nova.
 * A conta também importa: ao trocar de conta na mesma aba, a resposta da anterior ainda está no cache por um instante.
 */
export const subscriptionAnswer = (client: QueryClient): Answer | undefined => answers.get(client);

/** Uma busca cancelada que chega atrasada não faz a resposta atual parecer mais velha: fica a hora mais nova. */
export function subscriptionAnswered(client: QueryClient, answer: Answer): void {
  if (answer.askedAt >= (answers.get(client)?.askedAt ?? 0)) answers.set(client, answer);
}

/** Estado da assinatura (sub-projeto 24). A API é quem barra; isto só desenha. */
// `refetchInterval` como função é avaliada a cada resposta: liga e desliga a consulta na hora, sem esperar um render.
export function useSubscription(opts: { refetchInterval?: number | false | ((query: Query<SubscriptionDTO>) => number | false) } = {}) {
  const api = useApi();
  const userId = useAuth().user?.id;
  return useQuery({
    queryKey: SUBSCRIPTION_KEY,
    queryFn: async ({ client }) => {
      const askedAt = Date.now();
      const subscription = await api.get<SubscriptionDTO>('/me/subscription');
      subscriptionAnswered(client, { userId, askedAt });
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
