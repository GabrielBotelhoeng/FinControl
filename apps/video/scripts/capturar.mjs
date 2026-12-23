/* global document, getComputedStyle, innerHeight */
/**
 * Capturas reais do app para o vídeo de apresentação (sub-projeto 27), sempre pela demo pública (dados de exemplo, sem
 * cadastro). Gera WebP em `apps/video/assets/capturas/` e `capturas.json` com o tamanho de cada recorte em px do CSS.
 * Uso, na raiz do repositório: `node apps/video/scripts/capturar.mjs`.
 *
 * O que muda em relação à tela: a faixa "Modo demo" é escondida (quem tem conta não a vê) e a barra de navegação sai
 * numa imagem própria, para a página poder rolar por baixo dela no vídeo. Nenhum valor ou rótulo é alterado.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';


const URL_APP = process.env.VIDEO_APP_URL ?? 'https://fincontrol-gb.vercel.app';
const OUT = fileURLToPath(new URL('../assets/capturas/', import.meta.url));
// Tudo é gravado aqui e só vai para OUT quando a rodada inteira der certo, para nunca misturar capturas de rodadas diferentes.
await mkdir(OUT, { recursive: true });
const TMP = `${await mkdtemp(`${OUT}.nova-`)}/`;
const sizes = {};

async function save(name, png, dpr) {
  const file = `${TMP}${name}.webp`;
  const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'png_pipe', '-i', '-', '-c:v', 'libwebp', '-quality', '88', file], { input: png });
  if (run.status !== 0) throw new Error(`O ffmpeg não converteu ${name}: ${run.stderr ?? run.error}`);
  // Largura e altura ficam no cabeçalho do PNG (bytes 16 a 23).
  sizes[name] = { w: Math.round(png.readUInt32BE(16) / dpr), h: Math.round(png.readUInt32BE(20) / dpr) };
  console.log(name, sizes[name], `${Math.round((await stat(file)).size / 1024)} KB`);
}

const hideDemoBar = (page) =>
  page.evaluate(() => {
    const cta = [...document.querySelectorAll('a,button')].find((e) => e.textContent.trim() === 'Criar conta de verdade');
    let bar = cta;
    while (bar && !bar.textContent.includes('Modo demo')) bar = bar.parentElement;
    if (bar) bar.style.display = 'none';
  });
const setNav = (page, visible) =>
  page.evaluate((v) => {
    for (const nav of document.querySelectorAll('nav')) {
      let el = nav;
      while (el && getComputedStyle(el).position !== 'fixed') el = el.parentElement;
      if (el && el.getBoundingClientRect().top > innerHeight / 2) el.style.visibility = v ? '' : 'hidden';
    }
  }, visible);

async function open(page, path) {
  await page.goto(URL_APP + path, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1100); // gráficos e contagem do saldo
  await hideDemoBar(page);
}

async function long(page, name, height) {
  await setNav(page, false);
  const full = await page.evaluate(() => document.documentElement.scrollHeight);
  await save(name, await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: 390, height: Math.min(height, full) } }), 3);
  await setNav(page, true);
}
/** Recorta um componente; a barra de navegação sai da frente. */
async function part(page, name, locator, dpr = 3) {
  await setNav(page, false);
  await save(name, await locator.first().screenshot(), dpr);
}
/** Só a barra de navegação, com fundo transparente. */
async function nav(page, name) {
  const style = await page.addStyleTag({
    content: 'html,body{background:transparent!important} body *{visibility:hidden!important} nav,nav *{visibility:visible!important}',
  });
  await setNav(page, true);
  await save(name, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 744, width: 390, height: 100 } }), 3);
  await style.evaluate((e) => e.remove());
}

const browser = await chromium.launch({ args: ['--lang=pt-BR'], env: { ...process.env, LANGUAGE: 'pt_BR', LANG: 'pt_BR.UTF-8' } });
const base = { locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', colorScheme: 'light' };

async function phone(state) {
  const ctx = await browser.newContext({ ...base, storageState: state, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();

  await open(page, '/');
  await long(page, 'painel', 1500);
  await nav(page, 'nav-painel');

  await open(page, '/contas');
  await long(page, 'contas', 1300);
  await nav(page, 'nav-contas');
  await part(page, 'cartao', page.getByRole('article', { name: 'Cartão principal' }));
  await open(page, await page.getByRole('link', { name: 'Ver faturas' }).first().getAttribute('href'));
  await page.waitForTimeout(800);
  await long(page, 'fatura', 1100);
  await part(page, 'fatura-aberta', page.getByRole('region', { name: 'Fatura aberta' }));

  await open(page, '/dividas/plano');
  await long(page, 'quitacao', 2242);
  await nav(page, 'nav-mais');
  await part(page, 'quitacao-grafico', page.getByRole('region', { name: 'Saldo devedor ao longo do tempo' }));
  await part(page, 'quitacao-avalanche', page.getByRole('button', { name: /Avalanche/ }).or(page.getByRole('radio', { name: /Avalanche/ })));

  await open(page, '/emprestimos');
  await open(page, await page.getByRole('link', { name: /Ver detalhes/ }).first().getAttribute('href'));
  await part(page, 'emprestimo-taxa', page.getByRole('heading', { name: /Taxa real/ }).or(page.getByText(/^Taxa real/)));

  await open(page, '/planejamento');
  await long(page, 'planejamento', 1300);
  for (const [name, label] of [['orc-alimentacao', 'Alimentação'], ['orc-lazer', 'Lazer'], ['orc-moradia', 'Moradia']])
    await part(page, name, page.getByRole('article', { name: label, exact: true }));
  await page.getByRole('tab', { name: 'Metas' }).click();
  await page.waitForTimeout(700);
  await part(page, 'meta-reserva', page.getByRole('article', { name: 'Reserva de emergência' }));
  await part(page, 'meta-notebook', page.getByRole('article', { name: 'Notebook novo' }));

  await open(page, '/relatorios');
  await long(page, 'relatorios', 2300);

  // O lançamento de verdade, passo a passo; fica por último porque muda o saldo da demo.
  await open(page, '/');
  const shot = async (name) => save(name, await page.screenshot(), 3);
  await page.getByRole('button', { name: 'Novo lançamento' }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Novo lançamento' });
  await page.waitForTimeout(700);
  await shot('lanc-0');
  const amount = dialog.getByLabel('Valor');
  for (const [i, key] of ['8', '4', '9', '0'].entries()) {
    await amount.press(key);
    await shot(`lanc-${i + 1}`);
  }
  const description = dialog.getByLabel('Descrição');
  await description.click();
  for (const [i, text] of ['Feira', 'Feira da ', 'Feira da semana'].entries()) {
    await description.fill(text);
    await shot(`lanc-${i + 5}`);
  }
  const category = dialog.getByLabel('Categoria');
  const market = await category.locator('option').evaluateAll((o) => o.find((x) => x.textContent.includes('Mercado')).value);
  await category.selectOption(market);
  await shot('lanc-8');
  await dialog.getByLabel('Já está pago').check();
  await dialog.getByRole('button', { name: 'Salvar lançamento' }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot('lanc-9');
  await dialog.getByRole('button', { name: 'Salvar lançamento' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await open(page, '/lancamentos');
  await long(page, 'lancamentos', 1500);
  await nav(page, 'nav-lancamentos');
  await ctx.close();
}

async function desktop(state) {
  const ctx = await browser.newContext({ ...base, storageState: state, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await open(page, '/relatorios');
  await save('pc-relatorios', await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: 1440, height: 1700 } }), 2);
  await open(page, '/');
  await save('pc-painel', await page.screenshot(), 2);
  await ctx.close();
}

try {
  const ctx = await browser.newContext(base);
  const page = await ctx.newPage();
  await page.goto(`${URL_APP}/entrar`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Experimentar sem cadastro' }).click();
  await page.getByText('Criar conta de verdade').waitFor({ timeout: 30_000 });
  const state = await ctx.storageState();
  await ctx.close();
  await Promise.all([desktop(state), phone(state)]);
  await writeFile(`${TMP}capturas.json`, `${JSON.stringify(sizes, null, 2)}\n`);
  // capturas.json vai por último: enquanto ele não muda, a rodada nova ainda não vale.
  const novos = (await readdir(TMP)).sort((a, b) => a.endsWith('.json') - b.endsWith('.json'));
  for (const f of novos) await rename(`${TMP}${f}`, `${OUT}${f}`);
} finally {
  await browser.close();
  await rm(TMP, { recursive: true, force: true });
}
