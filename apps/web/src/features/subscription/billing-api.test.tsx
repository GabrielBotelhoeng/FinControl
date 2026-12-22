import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SUBSCRIPTION_KEY, subscriptionAnswer, useSubscription } from './api';
import { useCancelSubscription, useChangeCard, useChangePlan, useSubscribe } from './billing-api';

const api = { get: vi.fn(async (): Promise<unknown> => ({})), post: vi.fn(async (): Promise<unknown> => ({ status: 'nova' })) };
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

  it('superada por uma consulta mais nova da mesma conta: a resposta velha não entra no cache, e a assinatura é buscada de novo (CodeRabbit, PR #53)', async () => {
    let releaseBilling: (v: unknown) => void = () => {};
    api.post.mockImplementationOnce(() => new Promise((resolve) => (releaseBilling = resolve)));
    api.get.mockResolvedValueOnce({ status: 'inicial' }).mockResolvedValueOnce({ status: 'consulta' }).mockResolvedValueOnce({ status: 'final' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => ({ sub: useSubscription(), cancel: useCancelSubscription() }), { wrapper });
    await waitFor(() => expect(result.current.sub.data).toEqual({ status: 'inicial' }));

    let billing: Promise<unknown>;
    act(() => void (billing = result.current.cancel.mutateAsync(undefined)));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    await act(() => client.invalidateQueries({ queryKey: SUBSCRIPTION_KEY }));
    expect(client.getQueryData(SUBSCRIPTION_KEY)).toEqual({ status: 'consulta' });
    const consultedAt = subscriptionAnswer(client)!.askedAt;

    const seen: unknown[] = [];
    client.getQueryCache().subscribe(() => seen.push(client.getQueryData(SUBSCRIPTION_KEY)));
    await act(async () => {
      releaseBilling({ status: 'velha' });
      await billing;
    });
    expect(seen).not.toContainEqual({ status: 'velha' });
    // Quem espera a cobrança já encontra o estado novo.
    expect(client.getQueryData(SUBSCRIPTION_KEY)).toEqual({ status: 'final' });
    expect(subscriptionAnswer(client)!.askedAt).toBeGreaterThanOrEqual(consultedAt);
  });

  it('uma consulta cancelada pela cobrança que termina depois não registra a hora dela (CodeRabbit, PR #53)', async () => {
    let releaseBilling: (v: unknown) => void = () => {};
    let releaseQuery: (v: unknown) => void = () => {};
    api.get.mockReset().mockResolvedValueOnce({ status: 'inicial' }).mockImplementationOnce(() => new Promise((resolve) => (releaseQuery = resolve)));
    api.post.mockImplementationOnce(() => new Promise((resolve) => (releaseBilling = resolve)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => ({ sub: useSubscription(), cancel: useCancelSubscription() }), { wrapper });
    await waitFor(() => expect(result.current.sub.data).toEqual({ status: 'inicial' }));

    let billing: Promise<unknown>;
    act(() => void (billing = result.current.cancel.mutateAsync(undefined)));
    await new Promise((r) => setTimeout(r, 10));
    const queriedAt = Date.now();
    act(() => void client.invalidateQueries({ queryKey: SUBSCRIPTION_KEY }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    await act(async () => {
      releaseBilling({ status: 'cobrança' });
      await billing;
    });
    const billed = subscriptionAnswer(client);
    expect(billed!.askedAt).toBeLessThan(queriedAt);

    await act(async () => {
      releaseQuery({ status: 'cancelada' });
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(client.getQueryData(SUBSCRIPTION_KEY)).toEqual({ status: 'cobrança' });
    expect(subscriptionAnswer(client)).toEqual(billed);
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
