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

/**
 * Registra a resposta e diz se ela vale: `false` se já chegou outra, pedida depois. Quem grava no cache segue esta decisão,
 * para a hora e o conteúdo serem sempre da mesma resposta.
 */
export function subscriptionAnswered(client: QueryClient, answer: Answer): boolean {
  if (answer.askedAt < (answers.get(client)?.askedAt ?? 0)) return false;
  answers.set(client, answer);
  return true;
}

/** Estado da assinatura (sub-projeto 24). A API é quem barra; isto só desenha. */
// `refetchInterval` como função é avaliada a cada resposta: liga e desliga a consulta na hora, sem esperar um render.
export function useSubscription(opts: { refetchInterval?: number | false | ((query: Query<SubscriptionDTO>) => number | false) } = {}) {
  const api = useApi();
  const userId = useAuth().user?.id;
  return useQuery({
    queryKey: SUBSCRIPTION_KEY,
    queryFn: async (context) => {
      const askedAt = Date.now();
      const subscription = await api.get<SubscriptionDTO>('/me/subscription');
      // Cancelada (a cobrança respondeu antes): esta resposta não vai para o cache, e a hora dela também não conta. O `signal`
      // só é lido aqui: lido antes do pedido, o React Query passaria a cancelar a busca sempre que a tela desmontasse.
      if (!context.signal.aborted) subscriptionAnswered(context.client, { userId, askedAt });
      return subscription;
    },
    staleTime: 60_000,
    refetchInterval: opts.refetchInterval,
  });
}

/**
 * E-013: enquanto a assinatura nunca chegou, tenta de novo sozinho, esperando cada vez mais (5, 10, 20, 40 e no máximo 60 s).
 * Uma falha com a assinatura já na tela não entra aqui: quem avisa é o StaleSubscriptionNotice.
 */
export function firstAnswerRetryMs({ state }: Query<SubscriptionDTO>): number | false {
  if (state.data !== undefined || state.status !== 'error') return false;
  return Math.min(5_000 * 2 ** (state.errorUpdateCount - 1), 60_000);
}

/** Com a assinatura desatualizada (a última busca falhou), nenhum pagamento novo é enviado: pode já ter sido pago (CodeRabbit, PR #53). */
export const STALE_PAYMENT = 'Atualize a sua assinatura antes de pagar.';

/** Cadeado do Pro: só no Essencial. Carregando ou com erro, nada de cadeado (a API continua barrando). */
export function useProLocked(): boolean {
  return useSubscription().data?.plan === 'essential';
}
