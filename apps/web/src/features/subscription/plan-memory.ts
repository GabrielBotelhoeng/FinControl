import type { SubscriptionDTO } from '@fincontrol/shared';

const STORAGE_KEY = 'fincontrol-plano';

/** O plano de quem pode usar o app; bloqueada ou aguardando pagamento não conta. */
export type OpenPlan = Exclude<SubscriptionDTO['plan'], 'blocked'>;

/**
 * O plano visto na última visita desta conta neste aparelho (sub-projeto 28). Só serve para decidir se os pedidos da página
 * podem sair junto com o da assinatura (app/page-data.ts): não libera tela (quem decide é a resposta da assinatura, no
 * AppShell) nem dado (quem barra é a API). Bloqueada ou aguardando pagamento, a lembrança é apagada, e a próxima visita
 * espera a assinatura, sem a rajada de 402 do E-004.
 */
export function rememberPlan(userId: string, subscription: SubscriptionDTO): void {
  const { plan } = subscription;
  const open = plan !== 'blocked' && !(subscription.enforced && subscription.status === 'incomplete');
  try {
    if (open) localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId, plan }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sem armazenamento: a página espera a assinatura, como na primeira visita.
  }
}

export function rememberedPlan(userId: string): OpenPlan | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { userId?: unknown; plan?: unknown } | null;
    if (saved?.userId !== userId) return null;
    return saved.plan === 'pro' || saved.plan === 'essential' ? saved.plan : null;
  } catch {
    return null;
  }
}
