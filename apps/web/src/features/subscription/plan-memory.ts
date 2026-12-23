import type { SubscriptionDTO } from '@fincontrol/shared';

const STORAGE_KEY = 'fincontrol-plano';

/** O plano de quem pode usar o app; bloqueada ou aguardando pagamento não conta. */
export type OpenPlan = Exclude<SubscriptionDTO['plan'], 'blocked'>;

type Saved = { userId?: unknown; plan?: unknown; askedAt?: unknown } | null;
/** Sem armazenamento ou com o valor estragado, é como não haver lembrança. */
function read(): Saved {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Saved;
  } catch {
    return null;
  }
}

/**
 * O plano visto na última visita desta conta neste aparelho (sub-projeto 28). Só serve para decidir se os pedidos da página
 * podem sair junto com o da assinatura (app/page-data.ts): não libera tela (quem decide é a resposta da assinatura, no
 * AppShell) nem dado (quem barra é a API). Bloqueada ou aguardando pagamento, o plano é apagado, e a próxima visita espera
 * a assinatura, sem a rajada de 402 do E-004.
 *
 * `askedAt`: quando a resposta foi pedida. Com duas abas, uma resposta pedida antes da que está guardada é ignorada: a
 * lenta de uma aba não desfaz o bloqueio já visto na outra (CodeRabbit, PR #53). Por isso o bloqueio também fica
 * guardado, sem plano. Com `navigator.locks`, uma aba por vez lê, compara e grava; sem suporte, grava direto.
 */
export function rememberPlan(userId: string, subscription: SubscriptionDTO, askedAt: number): void {
  const save = () => saveIfNewer(userId, subscription, askedAt);
  // Os tipos do navegador dizem que sempre existe; Safari antigo e página sem HTTPS não têm.
  const locks = navigator.locks as LockManager | undefined;
  if (locks) locks.request(STORAGE_KEY, save).catch(save);
  else save();
}

function saveIfNewer(userId: string, subscription: SubscriptionDTO, askedAt: number): void {
  const { plan } = subscription;
  const open = plan !== 'blocked' && !(subscription.enforced && subscription.status === 'incomplete');
  try {
    const saved = read();
    const savedAt = typeof saved?.askedAt === 'number' ? saved.askedAt : 0;
    // Carimbo no futuro: o relógio do aparelho foi corrigido, e ele não serve para comparar.
    const comparable = savedAt <= Date.now();
    // No mesmo instante, vale o bloqueio.
    const older = askedAt < savedAt || (askedAt === savedAt && open && saved?.plan === null);
    if (comparable && older) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId, plan: open ? plan : null, askedAt }));
  } catch {
    // Sem armazenamento: a página espera a assinatura, como na primeira visita.
  }
}

export function rememberedPlan(userId: string): OpenPlan | null {
  const saved = read();
  if (saved?.userId !== userId) return null;
  return saved.plan === 'pro' || saved.plan === 'essential' ? saved.plan : null;
}
