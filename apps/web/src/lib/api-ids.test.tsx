import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { useArchiveAccount, useSaveAccount } from '../features/accounts/api';
import { useInvoiceDetail, usePayInvoice } from '../features/cards/api';
import { useDeleteCategory, useSaveCategory, useSaveSubcategory } from '../features/categories/api';
import {
  useCancelDebtAgreement, useDebtAgreement, useDebtNote, useDebtPayment, useDebtValuation, useDeleteDebt, useUpdateDebt,
} from '../features/debts/api';
import { useDeleteLoan, useRenameLoan } from '../features/loans/api';
import { useAddValuation, useAsset, useDeleteAsset, useDeleteValuation, useUpdateAsset } from '../features/net-worth/api';
import {
  useAddContribution, useDeleteContribution, useDeleteGoal, useGoal, useRemoveBudget, useSetBudget, useUpdateGoal,
} from '../features/planning/api';
import { useDeleteTransaction, usePayToggle, useUpdateTransaction } from '../features/transactions/api';
import { fakeApi } from '../test/fakes';
import { ApiProvider } from './api-context';

// Sem codificar, `../me` viraria outro caminho da API. As buscas de dívida, empréstimo e faturas estão no page-ahead.test.tsx.
const ID = '../me';
const OTHER = 'a/b?c';

function setup() {
  const asked: string[] = [];
  const record = (method: string) => (path: string) => {
    asked.push(`${method} ${path}`);
    return {};
  };
  const api = fakeApi(Object.fromEntries(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].map((method) => [`${method} /`, record(method)])));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ApiProvider client={api}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { asked, client, wrapper };
}

type MutationHook = () => { mutateAsync: (vars: never) => Promise<unknown> };

const MUTATIONS: [expected: string, hook: MutationHook, vars: unknown][] = [
  ['PATCH /accounts/..%2Fme', useSaveAccount, { id: ID }],
  ['POST /accounts/..%2Fme/archive', useArchiveAccount, { id: ID, archive: true }],
  ['POST /cards/..%2Fme/invoices/2026-12/payments', usePayInvoice, { cardId: ID, month: '2026-12' }],
  ['PATCH /categories/..%2Fme', useSaveCategory, { id: ID }],
  ['PATCH /categories/..%2Fme', useSaveSubcategory, { id: ID, parentId: OTHER, name: 'Feira' }],
  ['POST /categories/..%2Fme/subcategories', useSaveSubcategory, { parentId: ID, name: 'Feira' }],
  ['DELETE /categories/..%2Fme', useDeleteCategory, { id: ID }],
  ['DELETE /categories/..%2Fme?reassignTo=a%2Fb%3Fc', useDeleteCategory, { id: ID, reassignTo: OTHER }],
  ['PATCH /debts/..%2Fme', useUpdateDebt, { id: ID }],
  ['DELETE /debts/..%2Fme', useDeleteDebt, ID],
  ['POST /debts/..%2Fme/valuations', useDebtValuation, { id: ID }],
  ['POST /debts/..%2Fme/notes', useDebtNote, { id: ID }],
  ['POST /debts/..%2Fme/agreement', useDebtAgreement, { id: ID }],
  ['DELETE /debts/..%2Fme/agreement', useCancelDebtAgreement, ID],
  ['POST /debts/..%2Fme/payments', useDebtPayment, { id: ID }],
  ['PATCH /loans/..%2Fme', useRenameLoan, { id: ID, name: 'Carro' }],
  ['DELETE /loans/..%2Fme', useDeleteLoan, ID],
  ['PATCH /assets/..%2Fme', useUpdateAsset, { id: ID }],
  ['DELETE /assets/..%2Fme', useDeleteAsset, ID],
  ['POST /assets/..%2Fme/valuations', useAddValuation, { id: ID }],
  ['DELETE /assets/..%2Fme/valuations/a%2Fb%3Fc', useDeleteValuation, { id: ID, valuationId: OTHER }],
  ['PUT /budgets/..%2Fme', useSetBudget, { categoryId: ID, limit: 100 }],
  ['DELETE /budgets/..%2Fme', useRemoveBudget, ID],
  ['PATCH /goals/..%2Fme', useUpdateGoal, { id: ID }],
  ['DELETE /goals/..%2Fme', useDeleteGoal, ID],
  ['POST /goals/..%2Fme/contributions', useAddContribution, { goalId: ID }],
  ['DELETE /goals/..%2Fme/contributions/a%2Fb%3Fc', useDeleteContribution, { goalId: ID, contributionId: OTHER }],
  ['POST /transactions/..%2Fme/pay', usePayToggle, { id: ID, paid: true }],
  ['PATCH /transactions/..%2Fme?scope=future', useUpdateTransaction, { id: ID, scope: 'future', fields: {} }],
  ['DELETE /transactions/..%2Fme?scope=future', useDeleteTransaction, { id: ID, scope: 'future' }],
];

const QUERIES: [expected: string, hook: () => unknown, key: string[]][] = [
  ['GET /cards/..%2Fme/invoices/2026-12', () => useInvoiceDetail(ID, '2026-12'), ['cards', ID, 'invoices', '2026-12']],
  ['GET /assets/..%2Fme', () => useAsset(ID), ['assets', ID]],
  ['GET /goals/..%2Fme', () => useGoal(ID), ['goals', ID]],
];

describe('o id vai codificado no caminho da API', () => {
  it.each(MUTATIONS)('%s', async (expected, hook, vars) => {
    const { asked, wrapper } = setup();
    const { result } = renderHook(hook, { wrapper });
    await act(() => result.current.mutateAsync(vars as never));
    expect(asked).toEqual([expected]);
  });

  it.each(QUERIES)('%s, com o id original na chave do cache', async (expected, hook, key) => {
    const { asked, client, wrapper } = setup();
    renderHook(hook, { wrapper });
    await waitFor(() => expect(client.getQueryData(key)).toEqual({}));
    expect(asked).toEqual([expected]);
  });
});
