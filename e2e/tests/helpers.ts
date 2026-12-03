import { expect, type Page } from '@playwright/test';
import { currentUserId, startTrial } from './subscription-db';

/**
 * Abre uma página e espera o app assumir (`data-app-ready`, src/boot.tsx). Nas páginas públicas o HTML estático aparece
 * antes e o app hidrata depois da primeira pintura (sub-projeto 18): rolar antes disso não dispara as revelações.
 */
export async function openSite(page: Page, url = '/') {
  await page.goto(url);
  await page.locator('html[data-app-ready]').waitFor({ state: 'attached' });
}

export const uniqueEmail = (prefix: string) => `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@exemplo.com`;

/**
 * Cadastro por e-mail e senha pela tela de entrada; o provedor falso confirma na hora, como o autoconfirm. Sub-projeto
 * 25: a conta nova espera o cartão; o E2E não fala com o Mercado Pago, então o teste de 7 dias começa pelo banco
 * (`keepIncomplete` deixa a conta aguardando pagamento).
 */
export async function signUp(page: Page, opts: { name: string; email: string; password?: string; keepIncomplete?: boolean }) {
  await page.goto('/entrar?modo=cadastro');
  await page.getByLabel('Nome').fill(opts.name);
  await page.getByLabel('E-mail').fill(opts.email);
  await page.getByLabel('Senha').fill(opts.password ?? 'senha-segura-123');
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: /Escolha seu plano/ })).toBeVisible();
  if (opts.keepIncomplete) return;
  await startTrial(await currentUserId(page));
  await page.reload();
  await expect(page.getByRole('heading', { name: /Escolha seu plano/ })).toHaveCount(0);
}

/** Valores em centavos entram pela direita na máscara de dinheiro: "100000" vira R$ 1.000,00. */
export async function createAccount(page: Page, name: string, initialCents: string) {
  await page.goto('/contas');
  await page.getByRole('button', { name: 'Nova conta' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Nova conta' });
  await dialog.getByLabel('Nome').fill(name);
  await dialog.getByLabel('Saldo inicial').fill(initialCents);
  await dialog.getByRole('button', { name: 'Salvar conta' }).click();
  await expect(dialog).toBeHidden();
}

export async function openNewTransaction(page: Page) {
  await page.goto('/lancamentos');
  await page.getByRole('button', { name: 'Novo lançamento' }).first().click();
  return page.getByRole('dialog', { name: 'Novo lançamento' });
}

/**
 * Entra pela demo e só retorna quando o seed terminou e o app abriu.
 * Não basta esperar "Saldo em todas as contas": a tela de entrada tem um cartão decorativo com esse texto.
 */
export async function enterDemo(page: Page) {
  await page.goto('/entrar');
  await page.getByRole('button', { name: 'Experimentar sem cadastro' }).click();
  await expect(page).toHaveURL('/');
  // Só existe dentro do app em modo demo, em qualquer largura (o rótulo "Modo demo" some no celular).
  await expect(page.getByText('Criar conta de verdade')).toBeVisible();
}
