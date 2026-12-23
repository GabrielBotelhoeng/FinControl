import { expect, test, type Page } from '@playwright/test';
import { createAccount, signUp, uniqueEmail } from './helpers';
import { largada, SEM_ERROS, vigiar } from './vigia';

/**
 * Cinco pessoas usando o app ao mesmo tempo, cada uma no seu navegador (contexto), com dados que só ela tem.
 * `saldoGasto` é o saldo depois da compra de R$ 50,00.
 */
const SENHA = 'senha-segura-123';
const PESSOAS = [
  { nome: 'Alana', largura: 390, altura: 844, saldo: '111100', saldoTela: '1.111,00', saldoGasto: '1.061,00' },
  { nome: 'Breno', largura: 390, altura: 844, saldo: '222200', saldoTela: '2.222,00', saldoGasto: '2.172,00' },
  { nome: 'Cecilia', largura: 390, altura: 844, saldo: '333300', saldoTela: '3.333,00', saldoGasto: '3.283,00' },
  { nome: 'Davi', largura: 390, altura: 844, saldo: '444400', saldoTela: '4.444,00', saldoGasto: '4.394,00' },
  { nome: 'Elisa', largura: 1440, altura: 900, saldo: '555500', saldoTela: '5.555,00', saldoGasto: '5.505,00' },
].map((p) => ({ ...p, email: uniqueEmail(`simultaneo-${p.nome.toLowerCase()}`), conta: `Conta ${p.nome}`, compra: `Compra ${p.nome}` }));
type Pessoa = (typeof PESSOAS)[number];

/** Todas as telas do menu, pelo rótulo clicado, com o título esperado e o botão principal que abre uma janela. */
const TELAS: { menu: string; url: string; titulo: RegExp; botao?: string; janela?: RegExp }[] = [
  { menu: 'Contas', url: '/contas', titulo: /Suas\s*contas/, botao: 'Nova conta', janela: /Nova conta/ },
  { menu: 'Planejamento', url: '/planejamento', titulo: /Seu\s*planejamento/ },
  { menu: 'Calendário', url: '/calendario', titulo: /Calendário de\s*contas/ },
  { menu: 'Empréstimos', url: '/emprestimos', titulo: /Seus\s*empréstimos/, botao: 'Cadastrar empréstimo', janela: /Novo empréstimo/ },
  { menu: 'Dívidas', url: '/dividas', titulo: /Suas\s*dívidas/, botao: 'Nova dívida', janela: /Nova dívida/ },
  { menu: 'Patrimônio', url: '/patrimonio', titulo: /Seu\s*patrimônio/, botao: 'Novo bem', janela: /Novo bem/ },
  { menu: 'Resumo do mês', url: '/resumo', titulo: /Resumo do\s*mês/ },
  { menu: 'Relatórios', url: '/relatorios', titulo: /Seus\s*relatórios/ },
  { menu: 'Assistente', url: '/assistente', titulo: /Seu\s*assistente/ },
  { menu: 'Categorias', url: '/categorias', titulo: /Suas\s*categorias/, botao: 'Nova categoria', janela: /Nova categoria/ },
  { menu: 'Perfil', url: '/perfil', titulo: /Seu\s*perfil/ },
];

/** Troca de tela clicando no menu: a barra e a folha "Mais" no celular, o menu lateral no computador. */
async function irPeloMenu(page: Page, menu: string) {
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await page.getByRole('navigation', { name: 'Principal', exact: true }).getByRole('link', { name: menu }).click();
    return;
  }
  const barra = page.getByRole('navigation', { name: 'Principal (celular)' });
  if (await barra.getByRole('link', { name: menu }).count()) {
    await barra.getByRole('link', { name: menu }).click();
    return;
  }
  await barra.getByRole('button', { name: 'Mais' }).click();
  await page.getByRole('navigation', { name: 'Mais telas' }).getByRole('link', { name: menu }).click();
}

async function semDadosDosOutros(page: Page, eu: Pessoa) {
  const texto = await page.locator('body').innerText();
  for (const outra of PESSOAS.filter((p) => p !== eu)) {
    for (const dado of [outra.nome, outra.email, outra.saldoTela, outra.saldoGasto]) {
      expect(texto, `${eu.nome} viu dado de ${outra.nome} em ${new URL(page.url()).pathname}`).not.toContain(dado);
    }
  }
}

test('cinco pessoas ao mesmo tempo: login, todas as telas, lançamento criado e apagado, Planos', async ({ browser }, info) => {
  test.setTimeout(240_000);

  // Preparo: cada conta nasce com um saldo diferente. O que se mede vem depois, a partir do login.
  for (const p of PESSOAS) {
    const contexto = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await contexto.newPage();
    await signUp(page, { name: p.nome, email: p.email, password: SENHA });
    await createAccount(page, p.conta, p.saldo);
    await contexto.close();
  }

  const antesDoLogin = largada(PESSOAS.length);
  const antesDeLancar = largada(PESSOAS.length);
  const tempos: Record<string, Record<string, number>> = {};

  const usar = async (p: Pessoa) => {
    const contexto = await browser.newContext({ viewport: { width: p.largura, height: p.altura } });
    const page = await contexto.newPage();
    const vigia = vigiar(page);
    const t: Record<string, number> = (tempos[p.nome] = {});
    const medir = async (nome: string, fn: () => Promise<unknown>) => {
      const inicio = Date.now();
      await fn();
      t[nome] = Date.now() - inicio;
    };
    try {
      await page.goto('/entrar');
      await page.getByLabel('E-mail').fill(p.email);
      await page.getByLabel('Senha').fill(SENHA);
      await antesDoLogin.chegar();
      await medir('login', async () => {
        await page.locator('form').getByRole('button', { name: 'Entrar', exact: true }).click();
        await expect(page.getByLabel('Saldo total')).toContainText(p.saldoTela);
      });
      await semDadosDosOutros(page, p);

      for (const tela of TELAS) {
        await medir(tela.url, async () => {
          await irPeloMenu(page, tela.menu);
          await expect(page).toHaveURL(tela.url);
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(tela.titulo);
        });
        if (tela.botao) {
          await page.getByRole('main').getByRole('button', { name: tela.botao }).first().click();
          const janela = page.getByRole('dialog', { name: tela.janela });
          await expect(janela).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(janela).toBeHidden();
        }
        await semDadosDosOutros(page, p);
      }
      // O sino leva às notificações; a conta de cada um aparece só para ela.
      await page.locator('header a[href="/notificacoes"]').click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Suas\s*notificações/);

      // Todos lançam juntos.
      await irPeloMenu(page, 'Lançamentos');
      await expect(page).toHaveURL('/lancamentos');
      await antesDeLancar.chegar();
      await medir('criar lançamento', async () => {
        await page.getByRole('button', { name: 'Novo lançamento' }).filter({ visible: true }).first().click();
        const novo = page.getByRole('dialog', { name: 'Novo lançamento' });
        await novo.getByLabel('Valor').fill('5000');
        await novo.getByLabel('Descrição').fill(p.compra);
        await novo.getByLabel('Já está pago').check();
        await novo.getByRole('button', { name: 'Salvar lançamento' }).click();
        await expect(novo).toBeHidden();
        await expect(page.getByRole('listitem', { name: p.compra })).toBeVisible();
      });
      await expect(page.getByRole('listitem', { name: /^Compra / })).toHaveCount(1);
      await semDadosDosOutros(page, p);

      // A compra paga sai do saldo; sem isto, um lançamento que não mexe na conta passaria despercebido.
      await irPeloMenu(page, 'Contas');
      await expect(page.getByRole('article', { name: p.conta })).toContainText(p.saldoGasto);
      await irPeloMenu(page, 'Lançamentos');
      await expect(page.getByRole('listitem', { name: p.compra })).toBeVisible();

      await medir('apagar lançamento', async () => {
        await page.getByRole('button', { name: `Editar ${p.compra}` }).click();
        const editar = page.getByRole('dialog', { name: 'Editar lançamento' });
        await editar.getByRole('button', { name: 'Excluir' }).click();
        await expect(editar).toBeHidden();
        await expect(page.getByRole('listitem', { name: p.compra })).toHaveCount(0);
      });

      // Apagar devolve o saldo do começo.
      await irPeloMenu(page, 'Contas');
      await expect(page.getByRole('article', { name: p.conta })).toContainText(p.saldoTela);

      await irPeloMenu(page, 'Perfil');
      await page.getByRole('link', { name: 'Trocar plano' }).click();
      await expect(page).toHaveURL('/planos');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Escolha seu\s*plano/);
      await page.getByText('Anual', { exact: true }).click();
      await expect(page.getByText('por ano').first()).toBeVisible();
      await semDadosDosOutros(page, p);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'rolagem lateral').toBe(true);

      expect(vigia, `erros de ${p.nome}`).toEqual(SEM_ERROS);
    } catch (erro) {
      // Antes das capturas: quem espera na largada não fica preso.
      for (const portao of [antesDoLogin, antesDeLancar]) portao.abortar(p.nome);
      await info.attach(`falha-${p.nome}`, { body: await page.screenshot(), contentType: 'image/png' });
      await page.screenshot({ path: info.outputPath(`falha-${p.nome}.png`) });
      throw new Error(`${p.nome} (${p.largura}px): ${erro instanceof Error ? erro.message : String(erro)}\nVigia: ${JSON.stringify(vigia, null, 1)}`, { cause: erro });
    } finally {
      await contexto.close();
    }
  };

  // allSettled: a falha de uma pessoa não esconde o resultado das outras.
  const fim = await Promise.allSettled(PESSOAS.map(usar));
  console.log(`tempos (ms): ${JSON.stringify(tempos)}`);
  const falhas = fim.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as Error).message)] : []));
  expect(falhas).toEqual([]);
});
