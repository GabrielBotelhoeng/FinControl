import type {
  BudgetMonthDTO, ContributionInput, CreateGoalInput, ForecastMonthDTO, GoalContributionDTO, GoalDetailDTO, GoalDTO, UpdateGoalInput, YearMonth,
} from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';
import { useFinanceMutation } from '../accounts/api';

export const budgetMonthQuery = (api: ApiClient, month: YearMonth) => ({ queryKey: ['budgets', month], queryFn: () => api.get<BudgetMonthDTO>('/budgets', { month }) });

export function useBudgetMonth(month: YearMonth) {
  return useQuery(budgetMonthQuery(useApi(), month));
}

export const forecastQuery = (api: ApiClient) => ({ queryKey: ['planning', 'forecast'], queryFn: () => api.get<ForecastMonthDTO[]>('/planning/forecast', { months: 3 }) });

export function useForecast() {
  return useQuery(forecastQuery(useApi()));
}

export function useSetBudget() {
  const api = useApi();
  return useFinanceMutation(({ categoryId, limit }: { categoryId: string; limit: number }) => api.put(`/budgets/${encodeURIComponent(categoryId)}`, { limit }));
}

export function useRemoveBudget() {
  const api = useApi();
  return useFinanceMutation((categoryId: string) => api.del(`/budgets/${encodeURIComponent(categoryId)}`));
}

export const goalsQuery = (api: ApiClient) => ({ queryKey: ['goals'], queryFn: () => api.get<GoalDTO[]>('/goals') });

export function useGoals() {
  return useQuery(goalsQuery(useApi()));
}

export function useGoal(id: string) {
  const api = useApi();
  return useQuery({ queryKey: ['goals', id], queryFn: () => api.get<GoalDetailDTO>(`/goals/${encodeURIComponent(id)}`) });
}

export function useCreateGoal() {
  const api = useApi();
  return useFinanceMutation((input: CreateGoalInput) => api.post<GoalDetailDTO>('/goals', input));
}

export function useUpdateGoal() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: UpdateGoalInput & { id: string }) => api.patch<GoalDetailDTO>(`/goals/${encodeURIComponent(id)}`, input));
}

export function useDeleteGoal() {
  const api = useApi();
  return useFinanceMutation((id: string) => api.del(`/goals/${encodeURIComponent(id)}`));
}

export function useAddContribution() {
  const api = useApi();
  return useFinanceMutation(({ goalId, ...input }: ContributionInput & { goalId: string }) =>
    api.post<GoalContributionDTO>(`/goals/${encodeURIComponent(goalId)}/contributions`, input),
  );
}

export function useDeleteContribution() {
  const api = useApi();
  return useFinanceMutation(({ goalId, contributionId }: { goalId: string; contributionId: string }) =>
    api.del(`/goals/${encodeURIComponent(goalId)}/contributions/${encodeURIComponent(contributionId)}`),
  );
}
