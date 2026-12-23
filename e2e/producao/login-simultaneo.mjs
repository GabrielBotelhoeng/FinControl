/**
 * Login simultâneo de 3 contas de teste em PRODUÇÃO, só leitura. Quem roda é o usuário, que é o dono das senhas.
 *
 * 1) Crie o arquivo .secrets/qa-contas-producao.env (fora do Git) com estas 6 linhas, senhas entre aspas simples:
 *
 *      QA_EMAIL_1='conta1@exemplo.com'
 *      QA_SENHA_1='senha da conta 1'
 *      QA_EMAIL_2='conta2@exemplo.com'
 *      QA_SENHA_2='senha da conta 2'
 *      QA_EMAIL_3='conta3@exemplo.com'
 *      QA_SENHA_3='senha da conta 3'
 *
 * 2) Na pasta do projeto (C:\Users\botel\OneDrive\Desktop\FinControl), rode:
 *
 *      node --env-file=.secrets/qa-contas-producao.env e2e/producao/login-simultaneo.mjs
 *
 * Leva cerca de 1 minuto. São 2 rodadas com as 3 contas entrando juntas: a 1ª a 390, 1440 e 390 px, a 2ª com as larguras
 * trocadas. Assim a API fria (1ª rodada) é medida nas duas larguras. Elas passam por todas as telas e saem. Só o login e a
 * saída são enviados: qualquer outra gravação é bloqueada aqui e aparece no relatório. E-mails e senhas nunca são impressos.
 * Relatório e capturas: docs/equipe/capturas/producao-login-simultaneo/ (fora do Git); o relatório de cada execução fica
 * também com a hora no nome.
 *
 * QA_DIGITACAO_MS: tempo entre abrir a entrada e clicar em Entrar (padrão 5000, como quem digita). Use 0 para o pior caso,
 * o de quem tem a senha já preenchida: a API quase não tem tempo de acordar.
 *
 * Como o login é medido: do clique até o app aparecer, contado dentro da página a cada quadro. O waitFor do Playwright só
 * confere a cada 500 ms depois dos primeiros 270 ms, e arredondava os tempos. A rede vem do Chrome (CDP), com o preflight.
 * Durante o login a rede não é interceptada, porque a interceptação do Playwright responde ao preflight sozinha e desliga o
 * cache; ali quem barra gravações é a própria página, e depois do login a barreira volta para a rede.
 */
/* global document, window, requestAnimationFrame, XMLHttpRequest, location */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const BASE = process.env.QA_BASE ?? 'https://fincontrol-gb.vercel.app';
const SAIDA = process.env.QA_SAIDA ?? fileURLToPath(new URL('../../docs/equipe/capturas/producao-login-simultaneo/', import.meta.url));
const DIGITACAO_MS = Number(process.env.QA_DIGITACAO_MS || 5000);
if (!Number.isFinite(DIGITACAO_MS) || DIGITACAO_MS < 0) {
  console.error('QA_DIGITACAO_MS precisa ser um número de milissegundos, 0 ou mais.');
  process.exit(2);
}
const contas = [1, 2, 3].map((n) => ({ n, email: process.env[`QA_EMAIL_${n}`]?.trim(), senha: process.env[`QA_SENHA_${n}`] }));
const faltando = contas.flatMap((c) => [c.email ? [] : [`QA_EMAIL_${c.n}`], c.senha ? [] : [`QA_SENHA_${c.n}`]].flat());
if (faltando.length) {
  console.error(`Faltam no arquivo .secrets/qa-contas-producao.env: ${faltando.join(', ')}`);
  process.exit(2);
}
if (new Set(contas.map((c) => c.email.toLowerCase())).size !== 3) {
  console.error('Os 3 e-mails precisam ser diferentes.');
  process.exit(2);
}

/** Rótulo no menu, endereço e o título que prova que a tela trocou. */
const TELAS = [
  ['Lançamentos', '/lancamentos', /lançamentos/], ['Contas', '/contas', /contas/], ['Planejamento', '/planejamento', /planejamento/],
  ['Calendário', '/calendario', /Calendário/], ['Empréstimos', '/emprestimos', /empréstimos/], ['Dívidas', '/dividas', /dívidas/],
  ['Patrimônio', '/patrimonio', /patrimônio/], ['Resumo do mês', '/resumo', /Resumo/], ['Relatórios', '/relatorios', /relatórios/],
  ['Assistente', '/assistente', /assistente/], ['Categorias', '/categorias', /categorias/], ['Perfil', '/perfil', /perfil/],
];
/** Nenhum e-mail ou senha das contas sai no relatório, nem dentro de uma mensagem de erro. */
const mascarar = (s) => contas.reduce((t, c) => t.replaceAll(c.email, `[conta ${c.n}]`).replaceAll(c.senha, '[senha]'), String(s));
const semId = (url) => url.replace(/[?#].*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id');
/** Todos esperam o último e clicam juntos; quem falha antes também conta, para não travar os outros. */
function largada(total) {
  let faltam = total, abrir;
  const portao = new Promise((r) => (abrir = r));
  return () => (--faltam === 0 && abrir(), portao);
}

const LOGIN_OU_SAIDA = /\/auth\/v1\/(token|logout)$/;
const LEITURA = ['GET', 'HEAD', 'OPTIONS'];

/** Roda na página antes do app: recusa toda gravação que não seja login ou saída. */
function travarGravacoes() {
  const livre = (metodo, url) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(metodo.toUpperCase()) || /\/auth\/v1\/(token|logout)$/.test(new URL(url, location.href).pathname);
  const barrar = (metodo, url) => window.__qaBloqueou(metodo.toUpperCase(), new URL(url, location.href).href);
  const fetchReal = window.fetch;
  window.fetch = function (alvo, opcoes) {
    const pedido = typeof alvo === 'object' && 'url' in alvo ? alvo : null;
    const metodo = opcoes?.method ?? pedido?.method ?? 'GET';
    const url = pedido?.url ?? String(alvo);
    if (livre(metodo, url)) return fetchReal.call(this, alvo, opcoes);
    barrar(metodo, url);
    return Promise.reject(new TypeError('gravação bloqueada pelo roteiro de QA'));
  };
  const abrir = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (metodo, url, ...resto) {
    if (!livre(metodo, url)) {
      barrar(metodo, url);
      throw new TypeError('gravação bloqueada pelo roteiro de QA');
    }
    return abrir.call(this, metodo, url, ...resto);
  };
  navigator.sendBeacon = (url) => (barrar('BEACON', url), false);
}

/** Na página: hora do clique em Entrar e do primeiro quadro com o app (ou com o aviso de erro) visível. */
function cronometrarLogin() {
  const agora = () => performance.timeOrigin + performance.now();
  const visivel = (el) => !!el && el.getClientRects().length > 0;
  let clique = null;
  document.addEventListener('click', () => (clique ??= agora()), { capture: true });
  return new Promise((resolve) => {
    const olhar = () => {
      const app = visivel(document.querySelector('header a[href="/notificacoes"]'));
      const plano = [...document.querySelectorAll('h1,h2')].some((h) => visivel(h) && /Escolha seu\s*plano|Sua assinatura terminou/.test(h.textContent));
      const aviso = [...document.querySelectorAll('[role=alert]')].some((a) => visivel(a) && a.textContent.trim());
      if (clique !== null && (app || plano || aviso)) resolve({ clique, aberto: agora(), oque: app ? 'app' : plano ? 'sem plano' : 'aviso' });
      else requestAnimationFrame(olhar);
    };
    olhar();
  });
}

/** Rede vista pelo Chrome, com o preflight, que o Playwright não mostra. Só método, endereço sem parâmetros e tempos. */
async function gravarRede(contexto, page) {
  const cdp = await contexto.newCDPSession(page);
  const pedidos = new Map();
  cdp.on('Network.requestWillBeSent', (e) => {
    pedidos.set(e.requestId, { metodo: e.request.method, url: semId(e.request.url), tipo: e.type, inicio: e.wallTime * 1000, base: e.timestamp });
  });
  cdp.on('Network.responseReceived', (e) => {
    const p = pedidos.get(e.requestId);
    if (!p) return;
    const t = e.response.timing;
    p.status = e.response.status;
    p.cache = !!e.response.fromDiskCache;
    // Casa o pedido com a linha do log da Vercel.
    p.vercelId = e.response.headers['x-vercel-id'] ?? e.response.headers['X-Vercel-Id'];
    if (!t) return;
    p.conexao = t.connectStart >= 0 ? Math.round(t.connectEnd - t.connectStart) : 0;
    p.espera = Math.round(t.receiveHeadersEnd - t.sendEnd);
  });
  for (const nome of ['Network.loadingFinished', 'Network.loadingFailed']) {
    cdp.on(nome, (e) => {
      const p = pedidos.get(e.requestId);
      if (!p) return;
      p.fim = p.inicio + (e.timestamp - p.base) * 1000;
      if (e.errorText) p.erro = e.errorText;
    });
  }
  await cdp.send('Network.enable');
  return {
    /** Tempos em ms contados do clique em Entrar (negativo: antes dele). */
    desde: (clique) =>
      [...pedidos.values()]
        .filter((p) => /\/api\/v1\/|\/auth\/v1\//.test(p.url) || p.inicio >= clique)
        .sort((a, b) => a.inicio - b.inicio)
        .map(({ base: _base, inicio, fim, ...p }) => ({ ...p, inicio: Math.round(inicio - clique), fim: fim ? Math.round(fim - clique) : null })),
    parar: () => cdp.detach().catch(() => {}),
  };
}

/** Onde o tempo do login foi gasto. `token` e `assinatura` já incluem o preflight deles. `painelPronto`: a última resposta das buscas do Painel. */
function etapas(rede, aberto) {
  const achar = (fim, metodo) => rede.find((p) => p.url.endsWith(fim) && p.metodo === metodo && p.inicio >= 0);
  const token = achar('/auth/v1/token', 'POST');
  const assinatura = achar('/me/subscription', 'GET');
  const preflight = achar('/me/subscription', 'OPTIONS');
  const saude = rede.find((p) => p.url.endsWith('/health') && p.metodo === 'GET');
  const dura = (p) => (p?.fim == null ? null : p.fim - p.inicio);
  const api = rede.filter((p) => p.url.includes('/api/v1/') && p.fim != null && p.inicio >= 0);
  return {
    saude: dura(saude), saudeProntaNoClique: saude?.fim == null ? null : saude.fim <= 0,
    ateMandarToken: token?.inicio ?? null, token: dura(token),
    tokenAteAssinatura: token?.fim != null && assinatura ? assinatura.inicio - token.fim : null,
    preflightAssinatura: dura(preflight), assinatura: dura(assinatura),
    assinaturaAteAbrir: assinatura?.fim != null ? aberto - assinatura.fim : null,
    aberto, painelPronto: api.length ? Math.max(aberto, ...api.map((p) => p.fim)) : null,
  };
}

async function usar(browser, conta, largura, rodada, pronto) {
  const contexto = await browser.newContext({
    viewport: { width: largura, height: largura < 768 ? 844 : 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block',
  });
  const page = await contexto.newPage();
  page.setDefaultTimeout(20_000);
  const r = { rodada, conta: conta.n, largura, passou: false, falhas: [], erros: [], bloqueados: [], tempos: {} };
  page.on('console', (m) => m.type() === 'error' && r.erros.push(mascarar(`console em ${semId(page.url())}: ${m.text().slice(0, 250)}`)));
  page.on('pageerror', (e) => r.erros.push(mascarar(`exceção em ${semId(page.url())}: ${e.message.slice(0, 250)}`)));
  page.on('response', (x) => x.status() >= 400 && r.erros.push(`${x.request().method()} ${semId(x.url())} ${x.status()}`));
  // Só leitura: das gravações, passam apenas o login e a saída.
  const permitido = (metodo, url) => LEITURA.includes(metodo) || LOGIN_OU_SAIDA.test(new URL(url).pathname);
  await contexto.exposeBinding('__qaBloqueou', (_origem, metodo, url) => void r.bloqueados.push(`${metodo} ${semId(url)}`));
  await contexto.addInitScript(travarGravacoes);
  let naRede = false;
  // Prova de que a trava da página não deixou passar nada enquanto a rede não é interceptada.
  page.on('request', (q) => !naRede && !permitido(q.method(), q.url()) && r.falhas.push(`gravação ENVIADA: ${q.method()} ${semId(q.url())}`));
  const travarNaRede = async () => {
    await contexto.route('**/*', (rota) => {
      const q = rota.request();
      if (permitido(q.method(), q.url())) return rota.fallback();
      r.bloqueados.push(`${q.method()} ${semId(q.url())}`);
      return rota.abort();
    });
    naRede = true;
  };
  // Conferir antes de os dados chegarem não prova nada: espera as buscas da tela acabarem e ficarem 400 ms sem outra.
  const abertas = new Set();
  let ultima = Date.now();
  page.on('request', (q) => (abertas.add(q), (ultima = Date.now())));
  for (const fim of ['requestfinished', 'requestfailed']) page.on(fim, (q) => (abertas.delete(q), (ultima = Date.now())));
  const assentar = async () => {
    for (const limite = Date.now() + 10_000; Date.now() < limite && (abertas.size || Date.now() - ultima < 400); ) await page.waitForTimeout(50);
  };
  let largou = false;
  const largar = () => (largou ? undefined : ((largou = true), pronto()));
  const medir = async (nome, fn) => {
    const t = Date.now();
    await fn();
    r.tempos[nome] = Date.now() - t;
  };
  const conferir = async (onde) => {
    await assentar();
    const texto = (await page.locator('body').innerText()).toLowerCase();
    for (const o of contas) if (o !== conta && texto.includes(o.email.toLowerCase())) r.falhas.push(`viu o e-mail da conta ${o.n} em ${onde}`);
    const sobra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (sobra > 0) r.falhas.push(`rolagem lateral de ${sobra} px em ${onde}`);
  };
  try {
    const rede = await gravarRede(contexto, page);
    await page.goto(`${BASE}/entrar`);
    const abriu = Date.now();
    await page.getByLabel('E-mail').fill(conta.email);
    await page.getByLabel('Senha').fill(conta.senha);
    await page.waitForTimeout(Math.max(0, DIGITACAO_MS - (Date.now() - abriu)));
    await largar();
    const cronometro = page.evaluate(cronometrarLogin);
    let relogio;
    const limite = new Promise((_, recusar) => (relogio = setTimeout(() => recusar(new Error('o app não abriu em 20 s')), 20_000)));
    // O clique pode falhar antes de alguém esperar por estes dois: sem isto, viraria uma rejeição sem dono.
    limite.catch(() => {});
    cronometro.catch(() => {});
    let marca;
    try {
      await page.locator('form').getByRole('button', { name: 'Entrar', exact: true }).click();
      marca = await Promise.race([cronometro, limite]);
    } finally {
      clearTimeout(relogio);
    }
    if (marca.oque === 'aviso') throw new Error(`login recusado: ${await page.getByRole('alert').first().innerText()}`);
    r.tempos.login = Math.round(marca.aberto - marca.clique);
    if (marca.oque !== 'app') throw new Error('a conta entrou, mas está sem plano ativo: as telas do app não abrem');
    await conferir('/');
    r.rede = rede.desde(marca.clique);
    r.etapas = etapas(r.rede, r.tempos.login);
    await rede.parar();
    await travarNaRede();
    for (const [menu, url, titulo] of TELAS) {
      await medir(url, async () => {
        const lateral = page.getByRole('navigation', { name: 'Principal', exact: true });
        const barra = page.getByRole('navigation', { name: 'Principal (celular)' });
        if (largura >= 768) await lateral.getByRole('link', { name: menu }).click();
        else if (await barra.getByRole('link', { name: menu }).count()) await barra.getByRole('link', { name: menu }).click();
        else {
          await barra.getByRole('button', { name: 'Mais' }).click();
          await page.getByRole('navigation', { name: 'Mais telas' }).getByRole('link', { name: menu }).click();
        }
        await page.waitForURL(`${BASE}${url}`);
        await page.getByRole('heading', { level: 1, name: titulo }).waitFor();
        await page.getByRole('navigation', { name: 'Mais telas' }).waitFor({ state: 'detached' });
      });
      await conferir(url);
    }
    if (!(await page.locator('body').innerText()).toLowerCase().includes(conta.email.toLowerCase())) r.falhas.push('o Perfil não mostra o e-mail da própria conta');
    await page.screenshot({ path: `${SAIDA}/conta${conta.n}-perfil-${largura}.png` });
    for (const url of ['/notificacoes', '/planos', '/importar']) {
      await medir(url, async () => {
        await page.goto(BASE + url);
        await page.getByRole('heading', { level: 1 }).first().waitFor();
      });
      await conferir(url);
    }
    await page.goto(`${BASE}/perfil`);
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    await page.getByRole('button', { name: 'Sair', exact: true }).waitFor({ state: 'detached' });
  } catch (e) {
    r.falhas.push(mascarar(e.message.split('\n')[0]));
    // O campo do e-mail e o da senha ficam cobertos na captura.
    await page.screenshot({ path: `${SAIDA}/falha-conta${conta.n}-${largura}.png`, mask: [page.locator('input')] }).catch(() => {});
  } finally {
    void largar();
    await contexto.close();
  }
  r.passou = !r.falhas.length && !r.erros.length && !r.bloqueados.length;
  return r;
}

mkdirSync(SAIDA, { recursive: true });
const browser = await chromium.launch();
const resultados = [];
for (const [i, larguras] of [[390, 1440, 390], [1440, 390, 1440]].entries()) {
  const pronto = largada(contas.length);
  resultados.push(...(await Promise.all(contas.map((c, j) => usar(browser, c, larguras[j], i + 1, pronto)))));
}
await browser.close();
const quando = new Date().toISOString();
const relatorio = JSON.stringify({ quando, base: BASE, digitacaoMs: DIGITACAO_MS, resultados }, null, 1);
for (const nome of ['relatorio.json', `relatorio-${quando.slice(0, 19).replaceAll(':', '-')}Z.json`]) writeFileSync(`${SAIDA}/${nome}`, relatorio);
for (const r of resultados) {
  const piorTela = Object.entries(r.tempos).filter(([k]) => k !== 'login').sort((a, b) => b[1] - a[1])[0];
  console.log(`${r.passou ? 'PASSOU' : 'FALHOU'} rodada ${r.rodada}, conta ${r.conta} a ${r.largura} px | login ${r.tempos.login ?? '-'} ms | tela mais lenta ${piorTela?.join(' ') ?? '-'} ms`);
  const e = r.etapas;
  if (e) console.log(`   clique→token ${e.ateMandarToken} | token ${e.token} | token→assinatura ${e.tokenAteAssinatura} | assinatura ${e.assinatura} (com ${e.preflightAssinatura} de preflight) | até abrir ${e.assinaturaAteAbrir} | Painel completo ${e.painelPronto} | /health ${e.saude}, pronto no clique: ${e.saudeProntaNoClique}`);
  for (const linha of [...r.falhas, ...new Set(r.erros), ...new Set(r.bloqueados.map((b) => `gravação bloqueada: ${b}`))]) console.log(`   - ${linha}`);
}
console.log(`Relatório: ${SAIDA}`);
process.exitCode = resultados.every((r) => r.passou) ? 0 : 1;
