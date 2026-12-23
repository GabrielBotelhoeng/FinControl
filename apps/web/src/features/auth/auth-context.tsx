import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { forgetConversations } from '../assistant/storage';
import { forgetPayoffPlans } from '../debts/payoff-storage';
import { forgetThisDevice } from '../push/push-client';
import { deviceAccount, setDeviceAccount } from './device-account';
import { sessionKey, type AuthGateway, type AuthSession, type AuthUser } from './gateway';
import { hasStoredSession } from './stored-session';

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
   * Sai da conta; termina com os avisos do aparelho limpos. `refusedToken`: a saída veio de um 401 com esse token, e é
   * cancelada se ele já foi renovado. Uma sessão nova que entre enquanto a saída acontece fica.
   */
  signOut: (refusedToken?: string | null) => Promise<void>;
};

/** O que uma conta deixa no navegador e não pode ficar para a próxima pessoa. `keepUserId`: outra já entrou, e o dela fica. */
function forgetAccountData(keepUserId?: string) {
  forgetConversations(keepUserId);
  forgetPayoffPlans(keepUserId);
}

const AuthContext = createContext<AuthContextValue | null>(null);

type Props = {
  gateway: AuthGateway;
  /** Apaga no servidor a inscrição de avisos deste aparelho, com o token de quem está saindo. */
  dropPush?: (endpoint: string, token: string) => Promise<void>;
  children: ReactNode;
};

export function AuthProvider({ gateway, dropPush, children }: Props) {
  const [session, setSession] = useState<AuthSession | null | undefined>(undefined);
  // A última sessão conhecida, para a saída em andamento conferir sem esperar um render.
  const latest = useRef<AuthSession | null>(null);
  // A última conta desta aba que ainda não saiu normalmente. Continua aqui se a sessão só cair (expirou, por exemplo).
  const lastAccount = useRef<string | null>(null);

  /**
   * Outra conta no lugar da anterior, sem uma saída normal: os avisos e as conversas da anterior saem daqui. Não depende de
   * um 401, que pode nem vir, e o api-client ignora o de um token que já não é o da sessão (CodeRabbit, PR #53). A conta
   * anterior também fica guardada no aparelho (device-account.ts), para valer depois de uma recarga.
   */
  const enterAccount = useCallback((userId: string) => {
    if (lastAccount.current === userId) {
      // Saiu por outra aba, que apagou o registro, e voltou.
      if (deviceAccount() === null) setDeviceAccount(userId);
      return;
    }
    // Vale a guardada e a desta aba: com A, B e A de novo, a guardada ainda é A se os avisos não saíram na entrada de B, e quem
    // pode ter deixado avisos é B (CodeRabbit, PR #59).
    const previous = [deviceAccount(), lastAccount.current].find((id) => id !== null && id !== userId);
    lastAccount.current = userId;
    forgetAccountData(userId);
    if (!previous) return setDeviceAccount(userId);
    // Se o navegador não conseguir cancelar, a anterior fica guardada, e a próxima abertura tenta de novo.
    setDeviceAccount(previous);
    void forgetThisDevice().then((clean) => {
      if (clean && lastAccount.current === userId) setDeviceAccount(userId);
    });
  }, []);

  /** A página abriu sem sessão: o que ficou de quem usou por último sai daqui, sem esperar outra conta entrar. */
  const openWithoutSession = useCallback(() => {
    // Sem rede, o Supabase responde "sem sessão" com ela ainda guardada: a pessoa não saiu, e os avisos dela ficam.
    if (hasStoredSession()) return;
    forgetAccountData();
    if (deviceAccount() === null) return;
    void forgetThisDevice().then((clean) => {
      if (clean && lastAccount.current === null) setDeviceAccount(null);
    });
  }, []);

  useEffect(() => {
    let active = true;
    const update = (s: AuthSession | null) => {
      latest.current = s;
      if (s) enterAccount(s.user.id);
      setSession(s);
    };
    gateway.getSession().then((s) => {
      if (!active) return;
      update(s);
      if (!s) openWithoutSession();
    });
    const unsubscribe = gateway.onChange(update);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [gateway, enterAccount, openWithoutSession]);

  const getToken = useCallback(async () => (await gateway.getSession())?.accessToken ?? null, [gateway]);
  const currentUserId = useCallback(() => latest.current?.user.id, []);
  const signOut = useCallback(async (refusedToken?: string | null) => {
    const leaving = latest.current;
    if (!leaving) {
      // Outra aba já encerrou a sessão, e a pessoa pediu para sair nesta: a conversa e os avisos saem mesmo assim.
      if (refusedToken === undefined) {
        forgetAccountData();
        // Outra conta pode ter entrado durante a espera: o registro já é dela.
        if ((await forgetThisDevice()) && latest.current === null) setDeviceAccount(null);
      }
      return;
    }
    const leavingKey = sessionKey(leaving);
    // Outra sessão entrou (em outra aba, por exemplo). Token renovado é a mesma sessão.
    const replaced = () => latest.current !== null && sessionKey(latest.current) !== leavingKey;

    // 1. Decide, antes de desfazer qualquer coisa. Num 401, só sai se o token recusado ainda for o da sessão.
    if (refusedToken !== undefined) {
      const now = await gateway.getSession().catch(() => undefined);
      // Sessão ilegível: ninguém sai por engano (como no api-client.ts).
      if (now === undefined) return;
      // Com o token só renovado, tudo continua, inclusive os avisos. Com outra conta, quem limpa os da anterior é a chegada da
      // sessão nova (`update`): esta leitura pode estar atrasada, e trocar por ela limparia o que é da conta atual.
      if ((now?.accessToken ?? null) !== refusedToken) return;
    }
    // Assistente (A6): a conversa desta conta não fica na aba para a próxima pessoa.
    // Num 401 ela só é apagada depois da última conferência, porque a saída ainda pode ser cancelada.
    if (refusedToken === undefined) forgetAccountData();
    // 2. Web Push (sub-projeto 5, Parte B): limpa os avisos antes do logout: a pessoa (e as outras abas) só vê "deslogado" num
    // aparelho já limpo. A inscrição é sempre cancelada, mesmo com outra sessão já no lugar: o pior caso é ela ter de ligar os
    // avisos de novo, e nunca receber os da conta anterior (CodeRabbit, PR #53).
    // Na saída pedida, também no servidor, com o token ainda válido; num 401 ele já foi recusado.
    const dropOnServer = async (endpoint: string) => {
      // Lido agora, porque o do último render pode ter vencido. De outra conta, não serve.
      const now = await gateway.getSession().catch(() => null);
      await dropPush?.(endpoint, now?.user.id === leaving.user.id ? now.accessToken : leaving.accessToken);
    };
    const clean = await forgetThisDevice(undefined, refusedToken === undefined ? dropOnServer : undefined);
    // De novo, no fim de cada etapa: uma resposta atrasada do assistente pode ter gravado a conversa. A de outra conta que
    // tenha entrado fica.
    const forgetAgain = () => forgetAccountData(replaced() ? latest.current?.user.id : undefined);
    // 3. Confere de novo. Num 401, o token pode ter sido renovado durante a limpeza: a sessão vale, e ninguém sai.
    if (refusedToken !== undefined) {
      const now = await gateway.getSession().catch(() => undefined);
      if (now === undefined || (now?.accessToken ?? null) !== refusedToken) return;
    }
    forgetAgain();
    // Daqui em diante só uma sessão diferente interrompe a saída.
    if (replaced()) return;
    try {
      await gateway.signOut();
    } catch {
      // A sessão guardada já saiu no gateway, mesmo com o provedor fora do ar; a desta aba sai logo abaixo, aconteça o que acontecer.
    } finally {
      forgetAgain();
      // 4. A sessão que entrou com o logout no ar fica.
      if (!replaced()) {
        latest.current = null;
        lastAccount.current = null;
        // Os avisos não saíram do navegador: a conta continua guardada, e a próxima entrada ou abertura tenta de novo.
        if (clean) setDeviceAccount(null);
        setSession(null);
      }
    }
  }, [gateway, dropPush]);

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
