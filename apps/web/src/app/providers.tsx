import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { AuthProvider, useAuth } from '../features/auth/auth-context';
import { authStorageKey, createAuthClient } from '../features/auth/client';
import { createSupabaseGateway, type AuthGateway } from '../features/auth/gateway';
import { createApiClient } from '../lib/api-client';
import { ApiProvider } from '../lib/api-context';
import type { WebEnv } from '../lib/env';
import { createQueryClient } from '../lib/query-client';
import { ThemeProvider } from './theme';
import { UpdateNotice } from './update-notice';

function ApiFromAuth({ baseUrl, queryClient, children }: { baseUrl: string; queryClient: QueryClient; children: ReactNode }) {
  const { getToken, signOut } = useAuth();
  const client = useMemo(
    () =>
      createApiClient({
        baseUrl,
        getToken,
        // Sessão expirada: sai e deixa o RequireAuth levar para /entrar. O cache é limpo pelo ClearCacheOnUserChange, só se a
        // saída acontecer: limpar aqui esvaziaria as telas de uma sessão que continuou.
        onUnauthorized: (refusedToken) => void signOut(refusedToken),
        // Sub-projeto 24: venceu o teste ou o plano com a aba aberta; o AppShell redesenha com o estado novo.
        onPaymentRequired: () => void queryClient.invalidateQueries({ queryKey: ['subscription'] }),
      }),
    [baseUrl, queryClient, getToken, signOut],
  );
  return <ApiProvider client={client}>{children}</ApiProvider>;
}

/**
 * Limpa o cache do React Query quando a identidade muda (saída ou outra conta na mesma aba). As chaves das
 * consultas não levam o usuário; sem isto, os dados de uma pessoa poderiam aparecer por um instante para a próxima.
 */
export function ClearCacheOnUserChange({ queryClient }: { queryClient: QueryClient }) {
  const { status, user } = useAuth();
  const identity = status === 'loading' ? undefined : (user?.id ?? null);
  const previous = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (identity === undefined) return;
    if (previous.current !== undefined && previous.current !== identity) queryClient.clear();
    previous.current = identity;
  }, [identity, queryClient]);
  return null;
}

/**
 * Recebe a configuração já validada (main.tsx) e cria os serviços uma única vez. O build do HTML estático
 * (src/prerender.tsx) passa um `gateway` próprio, que nunca responde: a sessão só é conferida no navegador.
 */
export function AppProviders({ env, gateway: givenGateway, children }: { env: WebEnv; gateway?: AuthGateway; children: ReactNode }) {
  const [{ gateway, queryClient, dropPush }] = useState(() => ({
    gateway: givenGateway ?? createSupabaseGateway(createAuthClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY), authStorageKey(env.VITE_SUPABASE_URL)),
    queryClient: createQueryClient(),
    // Um cliente só para isto, com o token de quem está saindo: o do app usa o da sessão atual, que já pode ser outra, e um 401
    // nele pediria outra saída.
    dropPush: (endpoint: string, token: string) =>
      createApiClient({ baseUrl: env.VITE_API_URL, getToken: async () => token, onUnauthorized: () => {} }).post<void>('/push/unsubscribe', { endpoint }),
  }));
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider gateway={gateway} dropPush={dropPush}>
          <ClearCacheOnUserChange queryClient={queryClient} />
          <ApiFromAuth baseUrl={env.VITE_API_URL} queryClient={queryClient}>
            {children}
            <Toaster position="top-center" theme="system" containerAriaLabel="Avisos" toastOptions={{ className: 'font-sans' }} />
            {/* Versão nova do app (sub-projeto 19): no app e no site público, que também passa por aqui. */}
            <UpdateNotice />
          </ApiFromAuth>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
