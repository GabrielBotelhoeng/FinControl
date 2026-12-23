import type {
  CreateDebtInput, DebtAgreementInput, DebtDetailDTO, DebtDTO, DebtNoteInput, DebtPaymentInput, DebtValuationInput, UpdateDebtInput,
} from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';
import { useFinanceMutation } from '../accounts/api';

export const debtsQuery = (api: ApiClient) => ({ queryKey: ['debts'], queryFn: () => api.get<DebtDTO[]>('/debts') });

export function useDebts() {
  return useQuery(debtsQuery(useApi()));
}

export const debtQuery = (api: ApiClient, id: string) => ({ queryKey: ['debts', id], queryFn: () => api.get<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}`) });

/** `enabled: false` enquanto a dívida é excluída, para a invalidação não pedir um recurso apagado. */
export function useDebt(id: string, enabled = true) {
  return useQuery({ ...debtQuery(useApi(), id), enabled });
}

/** Toda ação na dívida mexe no total de dívidas (painel, relatórios) e às vezes em lançamentos: invalida tudo. */
export function useCreateDebt() {
  const api = useApi();
  return useFinanceMutation((input: CreateDebtInput) => api.post<DebtDetailDTO>('/debts', input));
}

export function useUpdateDebt() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: UpdateDebtInput & { id: string }) => api.patch<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}`, input));
}

export function useDeleteDebt() {
  const api = useApi();
  return useFinanceMutation((id: string) => api.del(`/debts/${encodeURIComponent(id)}`));
}

export function useDebtValuation() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: DebtValuationInput & { id: string }) => api.post<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}/valuations`, input));
}

export function useDebtNote() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: DebtNoteInput & { id: string }) => api.post<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}/notes`, input));
}

export function useDebtAgreement() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: DebtAgreementInput & { id: string }) => api.post<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}/agreement`, input));
}

export function useCancelDebtAgreement() {
  const api = useApi();
  return useFinanceMutation((id: string) => api.del(`/debts/${encodeURIComponent(id)}/agreement`));
}

export function useDebtPayment() {
  const api = useApi();
  return useFinanceMutation(({ id, ...input }: DebtPaymentInput & { id: string }) => api.post<DebtDetailDTO>(`/debts/${encodeURIComponent(id)}/payments`, input));
}
