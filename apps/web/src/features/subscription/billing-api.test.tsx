import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SUBSCRIPTION_KEY, subscriptionAnswer } from './api';
import { useCancelSubscription, useChangeCard, useChangePlan, useSubscribe } from './billing-api';

const api = { post: vi.fn(async (): Promise<unknown> => ({ status: 'nova' })) };
vi.mock('../../lib/api-context', () => ({ useApi: () => api }));
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: { id: 'u1' }, currentUserId: () => 'u1' }) }));

describe('mutações da cobrança', () => {
  it.each([
    ['assinar', useSubscribe], ['trocar o plano', useChangePlan], ['cancelar', useCancelSubscription], ['trocar o cartão', useChangeCard],
  ])('%s: a resposta fica com a hora do pedido, não a da chegada (CodeRabbit, PR #53)', async (_name, useIt) => {
    let sentAt = 0;
    api.post.mockImplementationOnce(async () => {
      sentAt = Date.now();
      await new Promise((r) => setTimeout(r, 30));
      return { status: 'nova' };
    });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useIt() as ReturnType<typeof useCancelSubscription>, { wrapper });
    const before = Date.now();
    await act(() => result.current.mutateAsync(undefined));
    expect(subscriptionAnswer(client)?.askedAt).toBeGreaterThanOrEqual(before);
    expect(subscriptionAnswer(client)?.askedAt).toBeLessThanOrEqual(sentAt);
    expect(subscriptionAnswer(client)?.userId).toBe('u1');
  });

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
