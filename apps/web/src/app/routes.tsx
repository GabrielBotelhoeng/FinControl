import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { ListSkeleton } from '../components/ui/states';
import { ProOnly } from '../features/subscription/pro-only';
import { preloadable } from '../lib/preloadable';
import type { PublicPath } from '../lib/public-head';
import { HomeGate, SitePage } from './home-gate';
import {
  AccountsPage, AssistantPage, CalendarPage, CategoriesPage, DashboardPage, DebtDetailPage, DebtsPage, ImportPage, InvoicesPage, LoanDetailPage, LoansPage,
  NetWorthPage, NotificationsPage, PayoffPage, PlanningPage, PlansPage, ProfilePage, ReportsPage, SummaryPage, TransactionsPage,
} from './pages';
import { RouteErrorPage } from './route-error-page';
import { ScrollToTop } from './scroll-to-top';

const LoginPage = lazy(() => import('../features/auth/login-page').then((m) => ({ default: m.LoginPage })));
const PrivacyPage = preloadable(() => import('../features/legal/privacy-page'));
const TermsPage = preloadable(() => import('../features/legal/terms-page'));

/**
 * Carrega o pedaço da página pública antes de hidratar o HTML estático dela (boot.tsx, sub-projeto 18): sem isso, a parte
 * em `lazy` fica desidratada, e a conferência da sessão faz o React descartar o HTML do servidor.
 */
export const preloadPublicPage = (path: PublicPath) => ({ '/': SitePage, '/privacidade': PrivacyPage, '/termos': TermsPage })[path].preload();

const page = (node: ReactNode) => <Suspense fallback={<ListSkeleton />}>{node}</Suspense>;

/** Rota de topo: a única que leva o `ScrollToTop`, que assim vale também para as filhas. */
const top = (node: ReactNode) => (
  <>
    <ScrollToTop />
    {node}
  </>
);

/** Uma tela que quebra, como um pedaço antigo que sumiu depois de um deploy (sub-projeto 19, A4), cai aqui, em português. */
const errorElement = <RouteErrorPage />;

/**
 * As rotas, sem o roteador: o navegador usa `createBrowserRouter` (router.tsx) e o build do HTML estático, o roteador
 * estático (src/prerender.tsx), com as mesmas rotas, para hidratar o mesmo HTML (sub-projeto 18, E1).
 */
export const routes: RouteObject[] = [
  { path: '/entrar', element: top(page(<LoginPage />)), errorElement },
  { path: '/privacidade', element: top(page(<PrivacyPage />)), errorElement },
  { path: '/termos', element: top(page(<TermsPage />)), errorElement },
  {
    path: '/',
    // Sem sessão, a `/` é o site de apresentação e as outras rotas levam à entrada (sub-projeto 17, S1).
    element: top(<HomeGate />),
    errorElement,
    children: [
      { index: true, element: page(<DashboardPage />) },
      { path: 'lancamentos', element: page(<TransactionsPage />) },
      { path: 'importar', element: page(<ImportPage />) },
      { path: 'contas', element: page(<AccountsPage />) },
      { path: 'cartoes/:id', element: page(<InvoicesPage />) },
      {
        path: 'emprestimos',
        element: page(
          <ProOnly feature="loans">
            <LoansPage />
          </ProOnly>,
        ),
      },
      {
        path: 'emprestimos/:id',
        element: page(
          <ProOnly feature="loans">
            <LoanDetailPage />
          </ProOnly>,
        ),
      },
      {
        path: 'dividas',
        element: page(
          <ProOnly feature="debts">
            <DebtsPage />
          </ProOnly>,
        ),
      },
      {
        path: 'dividas/plano',
        element: page(
          <ProOnly feature="debts">
            <PayoffPage />
          </ProOnly>,
        ),
      },
      {
        path: 'dividas/:id',
        element: page(
          <ProOnly feature="debts">
            <DebtDetailPage />
          </ProOnly>,
        ),
      },
      {
        path: 'patrimonio',
        element: page(
          <ProOnly feature="netWorth">
            <NetWorthPage />
          </ProOnly>,
        ),
      },
      { path: 'calendario', element: page(<CalendarPage />) },
      { path: 'planejamento', element: page(<PlanningPage />) },
      { path: 'relatorios', element: page(<ReportsPage />) },
      { path: 'resumo', element: page(<SummaryPage />) },
      { path: 'notificacoes', element: page(<NotificationsPage />) },
      {
        path: 'assistente',
        element: page(
          <ProOnly feature="assistant">
            <AssistantPage />
          </ProOnly>,
        ),
      },
      { path: 'planos', element: page(<PlansPage />) },
      { path: 'categorias', element: page(<CategoriesPage />) },
      { path: 'perfil', element: page(<ProfilePage />) },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
];
