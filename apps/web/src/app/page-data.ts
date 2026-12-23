import { addMonthsToYm, endOfMonth, monthOf, startOfMonth, todayInSaoPaulo, type YearMonth } from '@fincontrol/shared';
import { useQueryClient, type FetchQueryOptions, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { matchRoutes, useLocation } from 'react-router';
import { accountsQuery } from '../features/accounts/api';
import { assistantConfigQuery } from '../features/assistant/api';
import { useAuth } from '../features/auth/auth-context';
import type { AuthUser } from '../features/auth/gateway';
import { calendarMonth, calendarQuery } from '../features/calendar/api';
import { cardInvoicesQuery } from '../features/cards/api';
import { categoriesQuery } from '../features/categories/api';
import { byCategoryQuery, evolutionQuery, summaryQuery } from '../features/dashboard/api';
import { onboardingHiddenKey, onboardingQuery, readHidden } from '../features/dashboard/onboarding-query';
import { debtQuery, debtsQuery } from '../features/debts/api';
import { loanQuery, loansQuery } from '../features/loans/api';
import { netWorthQuery } from '../features/net-worth/api';
import { budgetMonthQuery, forecastQuery, goalsQuery } from '../features/planning/api';
import { pushConfigQuery } from '../features/push/api';
import { reportQuery } from '../features/reports/api';
import { rememberedPlan } from '../features/subscription/plan-memory';
import { repeatedQuery } from '../features/summary/api';
import { tagsQuery } from '../features/tags/api';
import { transactionsQuery } from '../features/transactions/api';
import type { ApiClient } from '../lib/api-client';
import { useApi } from '../lib/api-context';
import { monthParam } from '../lib/month-param';

type Ask = <TData, TKey extends QueryKey>(options: FetchQueryOptions<TData, Error, TData, TKey>) => void;
type Context = {
  ask: Ask;
  api: ApiClient;
  queryClient: QueryClient;
  user: AuthUser;
  pro: boolean;
  id: string;
  params: URLSearchParams;
  today: string;
  month: YearMonth;
};

/**
 * O que cada tela pede ao abrir, com as mesmas opções de consulta dos hooks dela: a tela encontra o pedido em andamento (ou
 * pronto) e não repete. O id do endereço vai codificado na consulta: `..%2Fme` não pode virar outro caminho da API. O page-ahead.test.tsx confere rota por rota. `pro`: tela que só o plano Pro abre.
 */
const PAGES: { path: string; pro?: boolean; load: (c: Context) => void }[] = [
  {
    path: '/',
    load: ({ ask, api, user, pro, month }) => {
      ask(summaryQuery(api, month));
      ask(evolutionQuery(api, 6));
      ask(byCategoryQuery(api, month));
      ask(accountsQuery(api, true));
      ask(categoriesQuery(api));
      if (pro) ask(assistantConfigQuery(api));
      if (!user.isAnonymous && !readHidden(onboardingHiddenKey(user.id))) ask(onboardingQuery(api));
    },
  },
  {
    path: '/lancamentos',
    load: ({ ask, api, queryClient, params, month }) => {
      const shown = monthParam(params, month);
      void queryClient.prefetchInfiniteQuery(transactionsQuery(api, { from: startOfMonth(shown), to: endOfMonth(shown) }));
      ask(accountsQuery(api, true));
      ask(categoriesQuery(api));
      ask(tagsQuery(api));
    },
  },
  {
    path: '/importar',
    load: ({ ask, api }) => {
      ask(accountsQuery(api, false));
      ask(categoriesQuery(api));
    },
  },
  { path: '/contas', load: ({ ask, api }) => ask(accountsQuery(api, false)) },
  {
    path: '/cartoes/:id',
    load: ({ ask, api, id }) => {
      ask(accountsQuery(api, true));
      ask(cardInvoicesQuery(api, id));
    },
  },
  { path: '/emprestimos', pro: true, load: ({ ask, api }) => ask(loansQuery(api)) },
  { path: '/emprestimos/:id', pro: true, load: ({ ask, api, id }) => ask(loanQuery(api, id)) },
  { path: '/dividas', pro: true, load: ({ ask, api }) => ask(debtsQuery(api)) },
  {
    path: '/dividas/plano',
    pro: true,
    load: ({ ask, api }) => {
      ask(loansQuery(api));
      ask(debtsQuery(api));
    },
  },
  { path: '/dividas/:id', pro: true, load: ({ ask, api, id }) => ask(debtQuery(api, id)) },
  { path: '/patrimonio', pro: true, load: ({ ask, api }) => ask(netWorthQuery(api)) },
  { path: '/calendario', load: ({ ask, api, params, today }) => ask(calendarQuery(api, calendarMonth(params, today))) },
  {
    path: '/planejamento',
    load: ({ ask, api, params, month }) => {
      if (params.get('aba') === 'metas') {
        ask(goalsQuery(api));
        ask(summaryQuery(api, month));
        return;
      }
      ask(budgetMonthQuery(api, month));
      ask(forecastQuery(api));
    },
  },
  { path: '/relatorios', load: ({ ask, api, month }) => ask(reportQuery(api, month, month)) },
  {
    path: '/resumo',
    load: ({ ask, api, month }) => {
      const previous = addMonthsToYm(month, -1);
      ask(reportQuery(api, previous, previous));
      ask(budgetMonthQuery(api, previous));
      ask(repeatedQuery(api));
    },
  },
  { path: '/assistente', pro: true, load: ({ ask, api }) => ask(assistantConfigQuery(api)) },
  {
    path: '/categorias',
    load: ({ ask, api }) => {
      ask(categoriesQuery(api));
      ask(tagsQuery(api));
    },
  },
  // Os dados pessoais (`/me`) esperam o portão: uma conta bloqueada desde a última visita não os recebe (CodeRabbit, PR #53).
  { path: '/perfil', load: ({ ask, api }) => ask(pushConfigQuery(api)) },
];

/**
 * Ao abrir o app, os dados da primeira tela saem junto com o pedido da assinatura, em vez de esperar a resposta dela
 * (sub-projeto 28). Só para a conta que estava liberada na última visita (plan-memory.ts): sem essa lembrança, tudo espera
 * o portão do AppShell, como no E-004. Os avisos do sino ficam de fora: a leitura deles grava quando cada um foi visto pela
 * primeira vez, então só o sino pede, ao montar (CodeRabbit, PR #53). O resultado fica no cache do React Query; quem monta a tela continua sendo o portão.
 */
export function usePageDataAhead() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const done = useRef(false);
  useEffect(() => {
    // Só na abertura: depois do portão, cada tela pede o que precisa ao montar.
    if (done.current || !user) return;
    done.current = true;
    const plan = rememberedPlan(user.id);
    if (!plan) return;
    const ask: Ask = (options) => void queryClient.prefetchQuery(options);
    const match = matchRoutes(PAGES, pathname)?.at(-1);
    if (!match || (match.route.pro && plan !== 'pro')) return;
    const today = todayInSaoPaulo();
    match.route.load({
      ask, api, queryClient, user, pro: plan === 'pro', id: match.params.id ?? '', params: new URLSearchParams(search), today, month: monthOf(today),
    });
  }, [api, queryClient, user, pathname, search]);
}
