import type { CategorySpendDTO, DashboardSummaryDTO, EvolutionPointDTO, YearMonth } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';

export const summaryQuery = (api: ApiClient, month: YearMonth) => ({ queryKey: ['dashboard', 'summary', month], queryFn: () => api.get<DashboardSummaryDTO>('/dashboard/summary', { month }) });

export function useSummary(month: YearMonth) {
  return useQuery(summaryQuery(useApi(), month));
}

export const evolutionQuery = (api: ApiClient, months = 6) => ({ queryKey: ['dashboard', 'evolution', months], queryFn: () => api.get<EvolutionPointDTO[]>('/dashboard/evolution', { months }) });

export function useEvolution(months = 6) {
  return useQuery(evolutionQuery(useApi(), months));
}

export const byCategoryQuery = (api: ApiClient, month: YearMonth) => ({ queryKey: ['dashboard', 'by-category', month], queryFn: () => api.get<CategorySpendDTO[]>('/dashboard/by-category', { month }) });

export function useByCategory(month: YearMonth) {
  return useQuery(byCategoryQuery(useApi(), month));
}
