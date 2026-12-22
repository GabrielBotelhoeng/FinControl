import { expect, test, type Page } from '@playwright/test';
import { signUp, uniqueEmail } from './helpers';
import { currentUserId, setPlan } from './subscription-db';

const SIZES = [
  { name: 'celular 360', width: 360, height: 780 },
  { name: 'celular 390', width: 390, height: 844 },
  { name: 'computador 1440', width: 1440, height: 900 },
];

/** A folha "Mais" no celular, o menu lateral no computador. */
async function menuLink(page: Page, name: RegExp) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole('navigation', { name: 'Principal (celular)' }).getByRole('button', { name: 'Mais' }).click();
    return page.getByRole('navigation', { name: 'Mais telas' }).getByRole('link', { name });
  }
  return page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name });
}

async function addCar(page: Page) {
  await page.goto('/patrimonio');
  await page.getByRole('button', { name: 'Novo bem' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Novo bem' });
  await dialog.getByLabel('Nome').fill('Carro');
  await dialog.getByLabel('Tipo').selectOption('vehicle');
  await dialog.getByLabel('Valor hoje').fill('4000000');
  await dialog.getByLabel('Desde quando você tem').fill('2025-06-01');
  await dialog.getByRole('button', { name: 'Salvar bem' }).click();
  await expect(dialog).toBeHidden();
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('teste → Essencial (cadeado e prévia) → Pro de volta, com os dados guardados', async ({ page }) => {
      await signUp(page, { name: 'Pedro Planos', email: uniqueEmail('planos') });
      await expect(page.getByText('Teste do Pro: faltam 7 dias')).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await addCar(page);

      await setPlan(await currentUserId(page), 'essential');
      await page.goto('/');
      // O painel carregou de verdade antes de conferir que o patrimônio não está nele.
      await expect(page.getByLabel('Saldo total')).toBeVisible();
      await expect(page.getByText(/Patrimônio líquido:/)).toHaveCount(0);
      await expect(await menuLink(page, /Patrimônio.*plano Pro/)).toBeVisible();
      await page.goto('/patrimonio');
      await expect(page.getByRole('heading', { name: 'Patrimônio é do plano Pro' })).toBeVisible();
      await expect(page.getByText('Seu bem continua guardado. No Pro, está tudo lá.')).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('link', { name: 'Fazer upgrade' }).click();
      await expect(page).toHaveURL('/planos');
      await expect(page.getByRole('heading', { name: 'Escolha seu plano' })).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);

      await setPlan(await currentUserId(page), 'pro');
      await page.goto('/patrimonio');
      await expect(page.getByRole('article', { name: 'Carro' })).toContainText('40.000,00');
    });

    test('conta nova aguardando pagamento: só a escolha do plano, sem o app, e sai', async ({ page }) => {
      await signUp(page, { name: 'Iara Inicio', email: uniqueEmail('aguarda'), keepIncomplete: true });
      await expect(page.getByText(/7 dias do Pro grátis/)).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Principal' })).toHaveCount(0);
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('button', { name: 'Escolher Pro' }).click();
      // Sem o Mercado Pago no E2E: o aviso de indisponível, nunca uma tela quebrada.
      await expect(page.getByText(/pagamento está indisponível agora/)).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      await page.getByRole('button', { name: 'Sair' }).click();
      // Sem sessão, a / volta a ser o site de apresentação.
      await expect(page.getByRole('heading', { name: /Escolha seu plano/ })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Entrar' }).first()).toBeVisible();
    });

    test('bloqueada: aviso com os dias, baixar os dados e excluir a conta', async ({ page }) => {
      await signUp(page, { name: 'Bruna Bloqueio', email: uniqueEmail('bloqueio') });
      // A faixa só aparece depois que a API criou a assinatura da conta nova.
      await expect(page.getByText('Teste do Pro: faltam 7 dias')).toBeVisible();
      await setPlan(await currentUserId(page), 'expired');
      await page.goto('/lancamentos');
      await expect(page.getByRole('heading', { name: 'Sua assinatura terminou' })).toBeVisible();
      await expect(page.getByText(/Seus dados ficam guardados até \d\d\/\d\d \(faltam 12 dias\)\./)).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);

      // Sub-projeto 28: os dados da página só saem junto com a assinatura para quem estava liberado na última visita. Já
      // sabendo do bloqueio, a visita seguinte pede só a assinatura, e nada do app aparece.
      const asked: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'GET' && r.url().includes('/api/v1/')) asked.push(new URL(r.url()).pathname.replace('/api/v1', ''));
      });
      await page.goto('/calendario');
      await expect(page.getByRole('heading', { name: 'Sua assinatura terminou' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(asked).toEqual(['/me/subscription']);
      await expect(page.getByRole('navigation', { name: 'Principal' })).toHaveCount(0);

      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Baixar meus dados' }).click();
      expect((await download).suggestedFilename()).toMatch(/^fincontrol-meus-dados-\d{4}-\d{2}-\d{2}\.json$/);

      await page.getByRole('button', { name: 'Excluir minha conta' }).click();
      const dialog = page.getByRole('dialog', { name: 'Excluir sua conta' });
      await dialog.getByLabel('Digite EXCLUIR para confirmar').fill('EXCLUIR');
      await dialog.getByRole('button', { name: 'Excluir definitivamente' }).click();
      await expect(page).toHaveURL(/\/entrar/);
    });
  });
}

test('a demo é sempre Pro, sem faixa nem cadeado (P10)', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('button', { name: 'Experimentar sem cadastro' }).click();
  await expect(page.getByText('Criar conta de verdade')).toBeVisible();
  await expect(page.getByText(/Teste do Pro/)).toHaveCount(0);
  await page.goto('/patrimonio');
  // A página do patrimônio abriu com os números antes de conferir que a prévia do cadeado não está nela.
  await expect(page.getByLabel('Patrimônio líquido hoje')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Patrimônio é do plano Pro' })).toHaveCount(0);
});
