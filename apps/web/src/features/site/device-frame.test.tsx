import { act, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CAPTURES } from './captures';
import { PhoneFrame, TabletFrame } from './device-frame';

describe('molduras do site (sub-projeto 21)', () => {
  it('o celular tem a ilha em cápsula e os cinco botões, só desenho (fora do leitor de tela e sem toque)', () => {
    const { container } = render(<PhoneFrame capture={CAPTURES.dashboardPhone} sizes="235px" className="w-[280px]" />);
    const phone = container.querySelector<HTMLElement>('[data-device="phone"]')!;
    // As medidas são frações da própria moldura: a raiz é o contêiner das unidades `cqw`.
    expect(phone).toHaveClass('@container', 'w-[280px]');
    const island = phone.querySelector('[data-island]')!;
    expect(island).toHaveAttribute('aria-hidden', 'true');
    expect(island).toHaveClass('rounded-full', 'aspect-[126/37]', 'w-[28.6%]');
    const buttons = [...phone.querySelectorAll('[data-device-button]')];
    expect(buttons).toHaveLength(5);
    expect(buttons.every((b) => b.getAttribute('aria-hidden') === 'true' && b.classList.contains('pointer-events-none'))).toBe(true);
    // Raio proporcional, nunca em px fixo (era o que deixava a moldura pequena redonda demais).
    expect(phone.innerHTML).not.toMatch(/rounded-\[\d+px\]/);
  });

  it('a captura entra com largura e altura (sem CLS) e o sizes de quem usa', () => {
    render(<PhoneFrame capture={CAPTURES.dashboardPhone} priority sizes="235px" />);
    const img = screen.getByRole('img', { name: CAPTURES.dashboardPhone.alt });
    expect(img).toHaveAttribute('width', String(CAPTURES.dashboardPhone.width));
    expect(img).toHaveAttribute('height', String(CAPTURES.dashboardPhone.height));
    expect(img).toHaveAttribute('sizes', '235px');
    expect(img).toHaveAttribute('fetchpriority', 'high');
  });

  it('o iPad tem a câmera na borda, três botões e a captura com largura e altura', () => {
    const { container } = render(<TabletFrame capture={CAPTURES.dashboardTablet} />);
    const tablet = container.querySelector<HTMLElement>('[data-device="tablet"]')!;
    expect(tablet).toHaveClass('@container');
    expect(tablet.querySelector('[data-camera]')).toHaveAttribute('aria-hidden', 'true');
    expect(tablet.querySelectorAll('[data-device-button][aria-hidden="true"]')).toHaveLength(3);
    expect(tablet.innerHTML).not.toMatch(/rounded-\[\d+px\]/);
    const img = screen.getByRole('img', { name: CAPTURES.dashboardTablet.alt });
    expect(img).toHaveAttribute('width', String(CAPTURES.dashboardTablet.width));
    expect(img).toHaveAttribute('loading', 'lazy');
  });

  it('o HTML do servidor hidrata sem diferença (o prerender do sub-projeto 18)', async () => {
    const tree = (
      <div>
        <PhoneFrame capture={CAPTURES.dashboardPhone} sizes="235px" />
        <TabletFrame capture={CAPTURES.dashboardTablet} />
      </div>
    );
    const host = document.createElement('div');
    host.innerHTML = renderToString(tree);
    document.body.append(host);
    const before = host.querySelector('[data-device="phone"]');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const recoverable = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(host, tree, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    // Os nós do servidor ficam (nada é trocado ao hidratar).
    expect(host.querySelector('[data-device="phone"]')).toBe(before);
    act(() => root?.unmount());
    host.remove();
    errors.mockRestore();
  });
});
