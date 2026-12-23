import type { BankDTO, CreateLoanInput, LoanDetailDTO, LoanDTO } from '@fincontrol/shared';
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api-client';
import { useApi } from '../../lib/api-context';
import { useFinanceMutation } from '../accounts/api';

export const loansQuery = (api: ApiClient) => ({ queryKey: ['loans'], queryFn: () => api.get<LoanDTO[]>('/loans') });

export function useLoans() {
  return useQuery(loansQuery(useApi()));
}

export const loanQuery = (api: ApiClient, id: string) => ({ queryKey: ['loans', id], queryFn: () => api.get<LoanDetailDTO>(`/loans/${encodeURIComponent(id)}`) });

/** `enabled: false` enquanto o empréstimo é excluído, para a invalidação não pedir um recurso apagado. */
export function useLoan(id: string, enabled = true) {
  return useQuery({ ...loanQuery(useApi(), id), enabled });
}

/** Instituições da última sincronização com o Banco Central; só busca a partir de 2 letras. */
export function useBanks(q: string) {
  const api = useApi();
  return useQuery({ queryKey: ['banks', q], queryFn: () => api.get<BankDTO[]>('/banks', { q }), enabled: q.length >= 2, staleTime: 60_000 });
}

/** Criar e excluir mexem em lançamentos, saldos e painel: as mutações invalidam tudo que depende disso. */
export function useCreateLoan() {
  const api = useApi();
  return useFinanceMutation((input: Omit<CreateLoanInput, 'installmentsPaidBefore'> & { installmentsPaidBefore: number }) =>
    api.post<LoanDetailDTO>('/loans', input),
  );
}

export function useRenameLoan() {
  const api = useApi();
  return useFinanceMutation(({ id, name }: { id: string; name: string }) => api.patch<LoanDetailDTO>(`/loans/${encodeURIComponent(id)}`, { name }));
}

export function useDeleteLoan() {
  const api = useApi();
  return useFinanceMutation((id: string) => api.del(`/loans/${encodeURIComponent(id)}`));
}
