const PREFIX = 'fincontrol-plano-quitacao:';

/** Uma chave por pessoa: quem entrar depois no mesmo navegador não vê os juros e o valor de outra (CodeRabbit). */
export const payoffStorageKey = (userId: string | undefined) => `${PREFIX}${userId ?? 'sem-sessao'}`;

/** São dados financeiros: saem do navegador com a conta. `keepUserId`: outra conta já entrou, e só o dela fica. */
export function forgetPayoffPlans(keepUserId?: string) {
  const keep = keepUserId === undefined ? null : payoffStorageKey(keepUserId);
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX) && key !== keep) localStorage.removeItem(key);
    }
  } catch {
    // Sem armazenamento: nada a apagar.
  }
}
