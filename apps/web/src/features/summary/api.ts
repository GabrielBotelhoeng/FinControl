import type { RepeatedSpending } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';

export const repeatedQuery = (api: ApiClient) => ({ queryKey: ['repeated'], queryFn: () => api.get<RepeatedSpending[]>('/repeated') });

export function useRepeated() {
  return useQuery(repeatedQuery(useApi()));
}
