import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { forgetConversations } from '../assistant/storage';
import { forgetThisDevice } from '../push/push-client';
import type { AuthGateway, AuthSession, AuthUser } from './gateway';

type Status = 'loading' | 'signed-in' | 'signed-out';

type AuthContextValue = {
  status: Status;
  user: AuthUser | null;
  isDemo: boolean;
  gateway: AuthGateway;
  getToken: () => Promise<string | null>;
  /** A conta de agora, e não a do último render: para uma resposta atrasada conferir se ainda é da mesma conta. */
  currentUserId: () => string | undefined;
  /**
   * Sai da conta. `refusedToken`: a saída veio de um 401 com esse token. Se a sessão mudar enquanto a saída acontece
   * (outra conta entrou; ou, no 401, o token foi renovado), a nova fica.
   */
  signOut: (refusedToken?: string | null) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ gateway, children }: { gateway: AuthGateway; children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null | undefined>(undefined);
  // A última sessão conhecida, para a saída em andamento conferir sem esperar um render.
  const latest = useRef<AuthSession | null>(null);

  useEffect(() => {
    let active = true;
    const update = (s: AuthSession | null) => {
      latest.current = s;
      setSession(s);
    };
    gateway.getSession().then((s) => active && update(s));
    const unsubscribe = gateway.onChange(update);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [gateway]);

  const getToken = useCallback(async () => (await gateway.getSession())?.accessToken ?? null, [gateway]);
  const currentUserId = useCallback(() => latest.current?.user.id, []);
  const signOut = useCallback(async (refusedToken?: string | null) => {
    const leaving = latest.current?.user.id;
    // Web Push (sub-projeto 5, Parte B): os avisos desta conta não ficam neste aparelho para a próxima pessoa.
    await forgetThisDevice();
    if (refusedToken === undefined) {
      const now = latest.current?.user.id;
      if (now !== undefined && now !== leaving) return;
    } else {
      // Sessão ilegível: ninguém sai por engano (como no api-client.ts).
      const current = await getToken().catch(() => undefined);
      if (current !== refusedToken) return;
    }
    // Assistente (A6): a conversa desta conta não fica na aba para a próxima pessoa.
    forgetConversations();
    try {
      await gateway.signOut();
    } catch {
      // Token já inválido: o provedor recusa o logout remoto, mas a sessão local precisa sair mesmo assim.
    } finally {
      latest.current = null;
      setSession(null);
    }
  }, [gateway, getToken]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status: session === undefined ? 'loading' : session ? 'signed-in' : 'signed-out',
      user: session?.user ?? null,
      isDemo: session?.user.isAnonymous ?? false,
      gateway,
      getToken,
      currentUserId,
      signOut,
    }),
    [session, gateway, getToken, currentUserId, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth precisa estar dentro de AuthProvider');
  return ctx;
}
