import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeGateway } from '../../test/fakes';
import { renderApp } from '../../test/render';
import { FEATURES } from './features';
import { renderSitePage } from './render-site';
import SitePage from './site-page';

const renderSite = () => renderSitePage({ gateway: fakeGateway(null).gateway });

describe('seções do site', () => {
  it('"Como funciona" mostra os três passos na ordem', async () => {
    await renderSite();
    const section = screen.getByRole('region', { name: /Três passos/ });
    const steps = within(section).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(steps).toEqual(['Cadastre suas contas', 'Lance ou importe o extrato', 'Veja para onde vai o dinheiro']);
  });

  it('recursos: cada recurso tem texto e captura com descrição, e a âncora #recursos', async () => {
    await renderSite();
    const section = document.getElementById('recursos')!;
    for (const f of FEATURES) {
      expect(within(section).getAllByRole('heading', { level: 3, name: f.title }).length).toBeGreaterThan(0);
      expect(within(section).getAllByRole('img', { name: f.capture.alt }).length).toBeGreaterThan(0);
    }
  });

  it('"Seus dados" traz as quatro garantias e liga para a privacidade e os termos', async () => {
    await renderSite();
    const section = screen.getByRole('region', { name: /assunto seu/ });
    expect(within(section).getAllByRole('listitem')).toHaveLength(4);
    expect(within(section).getByRole('link', { name: 'Política de privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(within(section).getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', '/termos');
  });

  it('continua com um h1 só depois das seções novas', async () => {
    await renderSite();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

/**
 * Quadros do navegador na mão (E-011). Com os quadros de verdade, o teste esperava o rodapé com `findByRole`, que refaz a
 * busca por papel na página inteira a cada seção que entra: quase todo o tempo ia nessas buscas, e com a máquina ocupada
 * elas passavam do prazo. Aqui cada quadro roda quando o teste manda, e dá para conferir o que entrou em cada um.
 */
function manualFrames() {
  let nextId = 0;
  const pending = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    pending.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  return () =>
    act(async () => {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback(performance.now()));
    });
}

describe('entrada das seções', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sem âncora, o primeiro quadro tem só o herói, e as outras seções entram uma por quadro, até o rodapé', async () => {
    const nextFrame = manualFrames();
    renderApp(<SitePage />, { gateway: fakeGateway(null).gateway, route: '/', path: '/' });
    // Só o herói e a faixa, por mais que a máquina demore: nada entra sem um quadro novo.
    await act(async () => {});
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(document.getElementById('planos')).toBeNull();
    expect(document.querySelector('footer')).toBeNull();
    const main = document.getElementById('conteudo')!;
    const first = main.childElementCount;

    // As sete seções, uma por quadro; o rodapé fecha a página no oitavo.
    for (let entered = 1; entered <= 7; entered++) {
      await nextFrame();
      expect(main.childElementCount).toBe(first + entered);
      expect(document.querySelector('footer')).toBeNull();
    }
    await nextFrame();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    expect(document.getElementById('planos')).not.toBeNull();
  });
});
