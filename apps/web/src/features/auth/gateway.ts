import type { GoTrueClient, Session } from '@supabase/auth-js';

export type AuthUser = { id: string; email: string | null; isAnonymous: boolean };
export type AuthSession = { user: AuthUser; accessToken: string };

/**
 * Identidade da sessão: o `session_id` do token do Supabase, que a renovação mantém e um login novo troca, mesmo na mesma
 * conta. Só para comparar sessões neste navegador (quem confere o token é a API). Sem ele, a conta.
 */
export function sessionKey(s: AuthSession): string {
  try {
    const payload = (s.accessToken.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    const { session_id: id } = JSON.parse(atob(payload)) as { session_id?: unknown };
    if (typeof id === 'string' && id) return id;
  } catch {
    // Token fora do formato.
  }
  return s.user.id;
}

/** Fronteira com o provedor de identidade. O app só conhece esta interface; os testes usam um fake. */
export interface AuthGateway {
  getSession(): Promise<AuthSession | null>;
  onChange(cb: (s: AuthSession | null) => void): () => void;
  signInWithPassword(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, name: string): Promise<{ needsConfirmation: boolean }>;
  signInWithGoogle(): Promise<void>;
  signInAnonymously(): Promise<void>;
  resetPassword(email: string): Promise<void>;
  /** Encerra a conta em todos os aparelhos; se o provedor falhar, encerra ao menos neste. */
  signOut(): Promise<void>;
}

const toSession = (s: Session | null): AuthSession | null =>
  s ? { accessToken: s.access_token, user: { id: s.user.id, email: s.user.email ?? null, isAnonymous: s.user.is_anonymous ?? false } } : null;

function check(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/** De quem é a sessão guardada neste navegador, lida direto: o `getSession` tentaria renovar um token vencido pela rede. */
function storedSessionKey(storageKey: string): string | null {
  try {
    const s = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Session | null;
    return s && sessionKey({ accessToken: s.access_token, user: { id: s.user.id, email: null, isAnonymous: false } });
  } catch {
    return null;
  }
}

/** `storageKey`: onde o `auth` guarda a sessão (client.ts). */
export function createSupabaseGateway(auth: GoTrueClient, storageKey: string): AuthGateway {
  return {
    async getSession() {
      const { data } = await auth.getSession();
      return toSession(data.session);
    },
    onChange(cb) {
      const { data } = auth.onAuthStateChange((_event, session) => cb(toSession(session)));
      return () => data.subscription.unsubscribe();
    },
    async signInWithPassword(email, password) {
      check((await auth.signInWithPassword({ email, password })).error);
    },
    async signUp(email, password, name) {
      // O link de confirmação volta ao site onde a conta foi criada (prévia ou produção), como o Google.
      const { data, error } = await auth.signUp({
        email,
        password,
        options: { data: { full_name: name }, emailRedirectTo: window.location.origin },
      });
      check(error);
      return { needsConfirmation: !data.session };
    },
    async signInWithGoogle() {
      check((await auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin } })).error);
    },
    async signInAnonymously() {
      check((await auth.signInAnonymously()).error);
    },
    async resetPassword(email) {
      check((await auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/perfil` })).error);
    },
    async signOut() {
      const leaving = storedSessionKey(storageKey);
      try {
        check((await auth.signOut()).error);
      } catch {
        // Sem rede ou com o provedor fora do ar, o logout global mantém a sessão guardada, e recarregar traria a conta de volta.
        // O `local` a apaga antes de falar com a rede. Se outra sessão entrou nesse meio-tempo (outra aba), ela fica.
        if (storedSessionKey(storageKey) !== leaving) return;
        // O erro do `local` é só do aviso ao servidor: neste aparelho a sessão já saiu.
        await auth.signOut({ scope: 'local' }).catch(() => undefined);
      }
    },
  };
}

const AUTH_MESSAGES: Record<string, string> = {
  'Invalid login credentials': 'E-mail ou senha incorretos.',
  'User already registered': 'Já existe uma conta com este e-mail. Tente entrar.',
  'Email not confirmed': 'Confirme seu e-mail antes de entrar. Procure a mensagem na sua caixa de entrada.',
};

export function translateAuthError(err: unknown): string {
  const message = err instanceof Error ? err.message : '';
  return AUTH_MESSAGES[message] ?? 'Não foi possível concluir agora. Tente novamente em instantes.';
}
