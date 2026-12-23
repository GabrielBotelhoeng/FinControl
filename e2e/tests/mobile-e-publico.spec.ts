import { expect, test, type Page } from '@playwright/test';
import { enterDemo } from './helpers';

test.describe('tela de 360 px', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  // Dividido em dois testes (CI do PR #50): as 22 páginas num teste só somavam ~30 s, o orçamento inteiro de um teste.
  // As conferências são as mesmas; só o conjunto de páginas de cada um muda.
  test('nenhuma página tem rolagem horizontal: início, lançamentos, contas, empréstimos e dívidas', async ({ page }) => {
    await enterDemo(page);
    await page.goto('/contas');
    const faturas = await page.getByRole('article', { name: 'Cartão principal' }).getByRole('link', { name: 'Ver faturas' }).getAttribute('href');
    await page.goto('/emprestimos');
    const emprestimo = await page.getByRole('article', { name: 'Financiamento do carro' }).getByRole('link', { name: /Ver detalhes/ }).getAttribute('href');
    await page.goto('/dividas');
    const divida = await page.getByRole('article', { name: 'Crediário da loja de móveis' }).getByRole('link', { name: /Ver detalhes/ }).getAttribute('href');
    await expectNoSideScroll(page, ['/', '/lancamentos', '/importar', '/contas', faturas!, '/emprestimos', emprestimo!, '/dividas', divida!, '/dividas/plano']);
  });

  test('nenhuma página tem rolagem horizontal: patrimônio, planejamento, calendário, relatórios, perfil e páginas públicas', async ({ page }) => {
    await enterDemo(page);
    await expectNoSideScroll(page, [
      '/patrimonio', '/planejamento', '/planejamento?aba=metas', '/calendario', '/resumo', '/relatorios', '/notificacoes', '/assistente', '/categorias', '/perfil', '/privacidade', '/termos',
    ]);
  });
});

async function expectNoSideScroll(page: Page, paths: string[]) {
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `rolagem horizontal em ${path}`).toBeLessThanOrEqual(0);
      // A área principal usa overflow-x: clip, que esconde o que passa da tela sem gerar rolagem: mede os elementos.
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll('main *')].filter((el) => {
          if (el.getBoundingClientRect().right <= document.documentElement.clientWidth + 0.5) return false;
          // Dentro de uma área com rolagem própria (ex.: filtros de Lançamentos), passar da borda é intencional.
          for (let p = el.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) {
            if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX)) return false;
          }
          return true;
        }).length,
      );
      expect(clipped, `conteúdo cortado na borda em ${path}`).toBe(0);
      // Cabeçalho (logo, selo da demo e sino): nada transborda da própria caixa, passa da borda ou fica por baixo do sino.
      const header = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const all = [...document.querySelectorAll('header *')] as HTMLElement[];
        // Páginas públicas (privacidade, termos) não têm sino.
        const bellEl = document.querySelector('header a[href="/notificacoes"]');
        // O selo do sino fica por fora do círculo de propósito: o sino e quem só o envolve ficam fora desta conta.
        const overflowing = all
          .filter((el) => !bellEl || (!el.contains(bellEl) && !bellEl.contains(el)))
          .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible')
          .map((el) => `${el.tagName}.${el.className}`.slice(0, 80));
        const outside = all.some((el) => el.getBoundingClientRect().right > width + 0.5);
        const bell = bellEl?.getBoundingClientRect();
        const underBell = all.filter((el) => {
          if (!bellEl || !bell || bellEl.contains(el) || el.contains(bellEl)) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.left < bell.right - 0.5 && bell.left < r.right - 0.5 && r.top < bell.bottom - 0.5 && bell.top < r.bottom - 0.5;
        }).length;
        return { overflowing, outside, underBell };
      });
      expect(header, `cabeçalho em ${path}`).toEqual({ overflowing: [], outside: false, underBell: 0 });
    }
}

test.describe('barra do celular a 360 px (sub-projeto 16, L6)', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test('o "+" abre o novo lançamento em qualquer tela e o "Mais" leva às outras telas', async ({ page }) => {
    await enterDemo(page);
    const bar = page.getByRole('navigation', { name: 'Principal (celular)' });
    // Os rótulos cabem nas cinco posições, sem cortar nem passar da tela.
    const labels = await bar.evaluate((nav) =>
      [...nav.querySelectorAll('a, button')].map((el) => ({ text: el.textContent, cut: el.scrollWidth > el.clientWidth + 1, right: el.getBoundingClientRect().right })),
    );
    expect(labels.filter((l) => l.cut || l.right > 360)).toEqual([]);

    await page.goto('/contas');
    await bar.getByRole('button', { name: 'Novo lançamento' }).click();
    const form = page.getByRole('dialog', { name: 'Novo lançamento' });
    await expect(form).toBeVisible();
    await form.getByRole('button', { name: 'Fechar' }).click();
    await expect(form).toBeHidden();

    await bar.getByRole('button', { name: 'Mais', exact: true }).click();
    const more = page.getByRole('dialog', { name: 'Mais' });
    await more.getByRole('link', { name: 'Dívidas' }).click();
    await expect(page).toHaveURL('/dividas');
    await expect(more).toBeHidden();
  });
});

test('a política de privacidade é pública e está ligada na tela de entrada', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Política de privacidade' }).first().click();
  await expect(page).toHaveURL('/privacidade');
  await expect(page.getByRole('heading', { level: 1, name: 'Política de Privacidade' })).toBeVisible();
});

test('os termos de uso são públicos, estão ligados na entrada e exigem 18 anos', async ({ page }) => {
  await page.goto('/entrar');
  await expect(page.getByText(/declara ter 18 anos ou mais/).first()).toBeVisible();
  await page.getByRole('link', { name: 'Termos de Uso' }).first().click();
  await expect(page).toHaveURL('/termos');
  await expect(page.getByRole('heading', { level: 1, name: 'Termos de Uso' })).toBeVisible();
  await expect(page.getByText(/maiores de 18 anos/)).toBeVisible();
});

test('rota protegida sem sessão leva para a entrada', async ({ page }) => {
  await page.goto('/lancamentos');
  await expect(page).toHaveURL(/\/entrar/);
});

// E-012: o brilho do fundo (`.aurora`) cresce com a animação. Medido com ela parada no ponto máximo: no começo não há sobra.
for (const width of [390, 1440]) {
  test(`o brilho do fundo não cria rolagem nas páginas públicas a ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/privacidade', '/termos', '/404.html']) {
      await page.goto(path);
      await expect(page.locator('.aurora')).toBeVisible();
      const extra = await page.evaluate(() => {
        const glow = document.getAnimations().filter((a) => (a as CSSAnimation).animationName === 'aurora-breathe');
        for (const animation of glow) {
          animation.pause();
          animation.currentTime = 7_999;
        }
        const root = document.documentElement;
        const end = Math.ceil(document.querySelector('.aurora')!.getBoundingClientRect().bottom + window.scrollY);
        return { glow: glow.length, side: root.scrollWidth - root.clientWidth, below: Math.max(0, root.scrollHeight - Math.max(root.clientHeight, end)) };
      });
      expect(extra, path).toEqual({ glow: 1, side: 0, below: 0 });
    }
  });
}
