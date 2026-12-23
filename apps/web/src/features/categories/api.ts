import type { CategoryDTO, CategoryType } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';
import { useFinanceMutation } from '../accounts/api';

export const categoriesQuery = (api: ApiClient) => ({ queryKey: ['categories'], queryFn: () => api.get<CategoryDTO[]>('/categories'), staleTime: 5 * 60_000 });

export function useCategories() {
  return useQuery(categoriesQuery(useApi()));
}

export type CategoryInput = { name: string; type: CategoryType; icon: string; color: string };

export function useSaveCategory() {
  const api = useApi();
  return useFinanceMutation(({ id, type, ...rest }: CategoryInput & { id?: string }) =>
    id ? api.patch<CategoryDTO>(`/categories/${encodeURIComponent(id)}`, rest) : api.post<CategoryDTO>('/categories', { ...rest, type }),
  );
}

/** Sub-projeto 15: cria na categoria `parentId` ou renomeia (só o nome: o ícone e a cor vêm da categoria, U2). */
export function useSaveSubcategory() {
  const api = useApi();
  return useFinanceMutation(({ id, parentId, name }: { id?: string; parentId: string; name: string }) =>
    id ? api.patch<CategoryDTO>(`/categories/${encodeURIComponent(id)}`, { name }) : api.post<CategoryDTO>(`/categories/${encodeURIComponent(parentId)}/subcategories`, { name }),
  );
}

export function useDeleteCategory() {
  const api = useApi();
  return useFinanceMutation(({ id, reassignTo }: { id: string; reassignTo?: string }) =>
    api.del(`/categories/${encodeURIComponent(id)}${reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : ''}`),
  );
}
