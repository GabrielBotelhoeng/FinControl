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
    if (refusedToken !== undefined) {
      // Sessão ilegível (`undefined`): ninguém sai por engano (como no api-client.ts).
      const now = await gateway.getSession().catch(() => undefined);
      if (now === undefined) return;
      if ((now?.accessToken ?? null) !== refusedToken) {
        // A saída foi cancelada. Com o token só renovado, os avisos deste aparelho continuam; com outra conta, saem.
        if (now && now.user.id !== leaving) await forgetThisDevice();
        return;
      }
    }
    // Decidida a saída, nada mais espera entre a conferência e o logout.
    // Web Push (sub-projeto 5, Parte B): os avisos desta conta não ficam neste aparelho para a próxima pessoa.
    const forgotten = forgetThisDevice();
    // Assistente (A6): a conversa desta conta não fica na aba para a próxima pessoa.
    forgetConversations();
    try {
      await gateway.signOut();
    } catch {
      // Token já inválido: o provedor recusa o logout remoto, mas a sessão local precisa sair mesmo assim.
    } finally {
      // Outra conta entrou com o logout no ar: a sessão dela fica.
      if (!latest.current || latest.current.user.id === leaving) {
        latest.current = null;
        setSession(null);
      }
    }
    await forgotten;
  }, [gateway]);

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
