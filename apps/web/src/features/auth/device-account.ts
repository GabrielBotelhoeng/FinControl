const STORAGE_KEY = 'fincontrol-conta-do-aparelho';

/**
 * O id da última conta que usou este aparelho e ainda não teve os avisos limpos. Guardado para a limpeza valer mesmo se a
 * página recarregar entre a queda de uma sessão e a entrada de outra conta. Só o id: nenhum dado da pessoa.
 */
export function deviceAccount(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setDeviceAccount(userId: string | null): void {
  try {
    if (userId === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, userId);
  } catch {
    // Sem armazenamento: vale só a memória da página (auth-context.tsx).
  }
}
