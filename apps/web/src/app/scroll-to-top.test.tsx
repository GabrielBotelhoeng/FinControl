import { act, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from './routes';
import { ScrollToTop } from './scroll-to-top';

describe('ScrollToTop', () => {
  let scrollTo = vi.spyOn(window, 'scrollTo');
  beforeEach(() => {
    scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });
  afterEach(() => scrollTo.mockRestore());

  function open(entry = '/lancamentos') {
    const router = createMemoryRouter([{ path: '*', element: <ScrollToTop /> }], { initialEntries: [entry] });
    render(<RouterProvider router={router} />);
    return (to: string | number, opts?: { replace?: boolean }) => act(() => (typeof to === 'number' ? router.navigate(to) : router.navigate(to, opts)));
  }

  it('sobe ao trocar de tela, na hora, e não ao abrir a página (recarregar mantém a posição)', async () => {
    const go = open();
    expect(scrollTo).not.toHaveBeenCalled();
    await go('/contas');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
    await go('/perfil', { replace: true });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('voltar e avançar ficam com o navegador', async () => {
    const go = open();
    await go('/contas');
    scrollTo.mockClear();
    await go(-1);
    await go(1);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('filtro na query e âncora não sobem', async () => {
    const go = open();
    await go('/lancamentos?tipo=despesa');
    await go('/lancamentos', { replace: true });
    await go('/#planos');
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('o mesmo endereço de novo sobe: o pagamento na conta nova sai da `/` para a própria `/`', async () => {
    const go = open('/');
    await go('/', { replace: true });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('todas as rotas de topo levam o ScrollToTop', () => {
    for (const { path, element } of routes) {
      const { children } = (element as ReactElement<{ children: ReactElement[] }>).props;
      expect(children[0]?.type, path).toBe(ScrollToTop);
    }
  });
});
