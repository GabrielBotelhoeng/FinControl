import { GoTrueClient } from '@supabase/auth-js';

/**
 * Chave da sessão no localStorage, montada como o supabase-js montava (`sb-<ref>-auth-token`). Se mudar, todo mundo
 * que está logado é deslogado (sub-projeto 18, E9).
 */
export function authStorageKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

const LOGOUT_TIMEOUT_MS = 5_000;

/**
 * O navegador espera minutos por um servidor que não responde, e a sessão ficaria no aparelho. Passado o limite, o pedido de
 * logout é cancelado e conta como falha de rede (gateway.ts segue com a saída só neste aparelho). Cancelar, e não só parar de
 * esperar: a resposta atrasada apagaria a sessão de quem tivesse entrado depois.
 */
const fetchWithLogoutLimit: typeof fetch = (input, init) => {
  if (!String(input).includes('/logout?')) return fetch(input, init);
  const limit = new AbortController();
  // Sem desligar quando a resposta começa: o corpo de uma resposta de erro também pode travar.
  setTimeout(() => limit.abort(new Error('O logout não respondeu a tempo.')), LOGOUT_TIMEOUT_MS);
  return fetch(input, { ...init, signal: limit.signal });
};

/**
 * Só o cliente do Auth (o app usa o Supabase apenas para o login): as mesmas opções, a mesma chave e os mesmos
 * cabeçalhos que o `createClient` do supabase-js passava, sem carregar o postgrest, o storage e o realtime.
 */
export function createAuthClient(supabaseUrl: string, anonKey: string): GoTrueClient {
  return new GoTrueClient({
    url: new URL('auth/v1', supabaseUrl.endsWith('/') ? supabaseUrl : `${supabaseUrl}/`).href,
    headers: { Authorization: `Bearer ${anonKey}`, apikey: anonKey },
    fetch: fetchWithLogoutLimit,
    storageKey: authStorageKey(supabaseUrl),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    flowType: 'implicit',
  });
}
