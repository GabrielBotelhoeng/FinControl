import { matchRoutes } from 'react-router';
import { preloadable } from '../lib/preloadable';

// As telas do app, cada uma num pedaço do bundle. As páginas públicas ficam no routes.tsx.
export const DashboardPage = preloadable(() => import('../features/dashboard/dashboard-page'));
export const TransactionsPage = preloadable(() => import('../features/transactions/transactions-page'));
export const AccountsPage = preloadable(() => import('../features/accounts/accounts-page'));
export const InvoicesPage = preloadable(() => import('../features/cards/invoices-page'));
export const LoansPage = preloadable(() => import('../features/loans/loans-page'));
export const LoanDetailPage = preloadable(() => import('../features/loans/loan-detail-page'));
export const DebtsPage = preloadable(() => import('../features/debts/debts-page'));
export const PayoffPage = preloadable(() => import('../features/debts/payoff-page'));
export const DebtDetailPage = preloadable(() => import('../features/debts/debt-detail-page'));
export const NetWorthPage = preloadable(() => import('../features/net-worth/net-worth-page'));
export const ImportPage = preloadable(() => import('../features/imports/import-page'));
export const CalendarPage = preloadable(() => import('../features/calendar/calendar-page'));
export const PlanningPage = preloadable(() => import('../features/planning/planning-page'));
export const SummaryPage = preloadable(() => import('../features/summary/summary-page'));
export const ReportsPage = preloadable(() => import('../features/reports/reports-page'));
export const AssistantPage = preloadable(() => import('../features/assistant/assistant-page'));
export const NotificationsPage = preloadable(() => import('../features/notifications/notifications-page'));
export const CategoriesPage = preloadable(() => import('../features/categories/categories-page'));
export const ProfilePage = preloadable(() => import('../features/profile/profile-page'));
export const PlansPage = preloadable(() => import('../features/subscription/plans-page'));

/** A tela de cada caminho (as mesmas rotas do routes.tsx; conferido no page-ahead.test.tsx). */
export const APP_PAGES = [
  { path: '/', page: DashboardPage },
  { path: '/lancamentos', page: TransactionsPage },
  { path: '/importar', page: ImportPage },
  { path: '/contas', page: AccountsPage },
  { path: '/cartoes/:id', page: InvoicesPage },
  { path: '/emprestimos', page: LoansPage },
  { path: '/emprestimos/:id', page: LoanDetailPage },
  { path: '/dividas', page: DebtsPage },
  { path: '/dividas/plano', page: PayoffPage },
  { path: '/dividas/:id', page: DebtDetailPage },
  { path: '/patrimonio', page: NetWorthPage },
  { path: '/calendario', page: CalendarPage },
  { path: '/planejamento', page: PlanningPage },
  { path: '/relatorios', page: ReportsPage },
  { path: '/resumo', page: SummaryPage },
  { path: '/notificacoes', page: NotificationsPage },
  { path: '/assistente', page: AssistantPage },
  { path: '/planos', page: PlansPage },
  { path: '/categorias', page: CategoriesPage },
  { path: '/perfil', page: ProfilePage },
];

/**
 * Pede o pedaço da tela que vai abrir sem esperar a sessão nem a assinatura (sub-projeto 28). Descoberto só depois delas, ele
 * abria um segundo `Suspense`, e o React só troca um fallback recém-mostrado depois de 300 ms: era essa a espera de cada
 * página. Uma falha aqui não é erro: ao desenhar, o `lazy` tenta de novo.
 */
export async function preloadPage(pathname: string): Promise<void> {
  await matchRoutes(APP_PAGES, pathname)?.at(-1)?.route.page.preload().catch(() => {});
}
