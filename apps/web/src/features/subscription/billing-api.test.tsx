import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SUBSCRIPTION_KEY } from './api';
import { useCancelSubscription } from './billing-api';

const api = { post: vi.fn(async () => ({ status: 'nova' })) };
vi.mock('../../lib/api-context', () => ({ useApi: () => api }));

describe('mutações da cobrança', () => {
  it('uma busca antiga da assinatura que chega depois do POST não apaga o resumo novo (CodeRabbit)', async () => {
    let releaseStale: (v: { status: string }) => void = () => {};
    const queryFn = () => new Promise<{ status: string }>((resolve) => (releaseStale = resolve));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

    const { result } = renderHook(() => ({ sub: useQuery({ queryKey: SUBSCRIPTION_KEY, queryFn }), cancel: useCancelSubscription() }), { wrapper });
    await waitFor(() => expect(result.current.sub.isFetching).toBe(true));

    await act(() => result.current.cancel.mutateAsync(undefined));
    act(() => releaseStale({ status: 'antiga' }));

    await waitFor(() => expect(client.getQueryData(SUBSCRIPTION_KEY)).toEqual({ status: 'nova' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(client.getQueryData(SUBSCRIPTION_KEY)).toEqual({ status: 'nova' });
  });
});
