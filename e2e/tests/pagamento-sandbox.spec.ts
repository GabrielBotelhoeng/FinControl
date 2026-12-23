import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { signUp, uniqueEmail } from './helpers';
import { largada, vigiar } from './vigia';

/**
 * Três pessoas assinando ao mesmo tempo no sandbox do Mercado Pago: dois cartões e um Pix anual. Fala com o Mercado
 * Pago de verdade (credenciais de TESTE), então só roda com as variáveis no ambiente; sem elas, é pulado (como no CI).
 * O cartão de teste vem de E2E_MP_CARD e E2E_MP_DOC para nenhum número ficar no código.
 */
const { MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET, MP_TEST_PAYER_EMAIL, VITE_MP_PUBLIC_KEY, E2E_MP_CARD, E2E_MP_DOC } = process.env;
const API = 'http://localhost:3334/api/v1';

const PESSOAS = [
  { nome: 'Gustavo', largura: 390, altura: 844, plano: 'Essencial', ciclo: 'Mensal', meio: 'cartao', titulo: 'Essencial mensal' },
  { nome: 'Helena', largura: 1440, altura: 900, plano: 'Pro', ciclo: 'Mensal', meio: 'cartao', titulo: 'Pro mensal' },
  { nome: 'Igor', largura: 390, altura: 844, plano: 'Pro', ciclo: 'Anual', meio: 'pix', titulo: 'Pro anual' },
].map((p) => ({ ...p, email: uniqueEmail(`paga-${p.nome.toLowerCase()}`) }));

async function preencherCartao(page: Page) {
  const campo = async (rotulo: string, texto: string) => {
    // Os campos do cartão ficam em iframes do Mercado Pago, um por campo.
    await expect
      .poll(async () => {
        for (const f of page.frames()) if (await f.locator(`input[aria-label="${rotulo}"]`).count().catch(() => 0)) return true;
        return false;
      }, { timeout: 45_000, message: `campo ${rotulo} do Mercado Pago` })
      .toBe(true);
    for (const f of page.frames()) {
      const el = f.locator(`input[aria-label="${rotulo}"]`);
      if (await el.count().catch(() => 0)) {
        await el.click();
        await el.pressSequentially(texto, { delay: 40 });
        return;
      }
    }
  };
  await campo('Número do cartão', E2E_MP_CARD!);
  await campo('Data de vencimento', '1130');
  await campo('Código de segurança', '123');
  await page.locator('input[name=HOLDER_NAME]').fill('APRO');
  await page.locator('input[name=DOCUMENT]').fill(E2E_MP_DOC!);
  const email = page.locator('input[name=EMAIL]');
  if (await email.count()) await email.fill(MP_TEST_PAYER_EMAIL!);
}

/**
 * O Mercado Pago não alcança o localhost: o aviso é assinado aqui, com o segredo de teste. Ele só leva o id; quem diz
 * se foi pago é o Mercado Pago, consultado pela API.
 */
async function avisar(orderId: string) {
  const ts = String(Math.floor(Date.now() / 1000));
  const requestId = randomUUID();
  const v1 = createHmac('sha256', MP_WEBHOOK_SECRET!).update(`id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  const r = await fetch(`${API}/billing/webhook?data.id=${orderId}&type=order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId },
    body: JSON.stringify({ id: randomUUID(), type: 'order' }),
  });
  return { status: r.status, corpo: (await r.json()) as { result?: string } };
}

/**
 * Cancela pela API, sem depender da tela que pode ter falhado. 409 é "sua conta não tem assinatura no cartão".
 * Devolve o que aconteceu, em vez de lançar, para não esconder a falha original.
 */
async function cancelarNaApi(page: Page): Promise<string> {
  try {
    const status = await page.evaluate(async (api) => {
      const chave = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k))!;
      const { access_token } = JSON.parse(localStorage.getItem(chave)!) as { access_token: string };
      const r = await fetch(`${api}/billing/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(20_000) });
      return r.status;
    }, API);
    if (status < 300) return 'assinatura de teste cancelada';
    if (status === 409) return 'nada a cancelar, a API não registrou assinatura';
    return `NÃO cancelou, a API respondeu ${status}: conferir no sandbox`;
  } catch (erro) {
    return `NÃO cancelou (${erro instanceof Error ? erro.message : String(erro)}): conferir no sandbox`;
  }
}

test('três pessoas assinam ao mesmo tempo no sandbox e cada uma fica no plano certo', async ({ browser }, info) => {
  test.skip(!MP_ACCESS_TOKEN || !MP_WEBHOOK_SECRET || !MP_TEST_PAYER_EMAIL || !VITE_MP_PUBLIC_KEY || !E2E_MP_CARD || !E2E_MP_DOC, 'Sem as credenciais de teste do Mercado Pago');
  test.setTimeout(300_000);
  const antesDePagar = largada(PESSOAS.length);
  const estados: Record<string, unknown> = {};

  const assinar = async (p: (typeof PESSOAS)[number]) => {
    const contexto = await browser.newContext({ viewport: { width: p.largura, height: p.altura } });
    const page = await contexto.newPage();
    const vigia = vigiar(page);
    // Do clique em Pagar até o cancelamento confirmado: a assinatura pode existir mesmo se a resposta não chegou.
    let podeTerAssinatura = false;
    try {
      await signUp(page, { name: p.nome, email: p.email, keepIncomplete: true });
      await page.getByRole('radio', { name: p.ciclo }).click();
      await page.getByRole('button', { name: `Escolher ${p.plano}` }).click();
      if (p.meio === 'cartao') await preencherCartao(page);
      else await page.getByRole('tab', { name: 'Pix' }).click();
      await info.attach(`${p.nome}-antes`, { body: await page.screenshot({ mask: [page.locator('iframe'), page.locator('input')] }), contentType: 'image/png' });

      await antesDePagar.chegar();
      const inicio = Date.now();
      let aviso: unknown = null;
      if (p.meio === 'cartao') {
        podeTerAssinatura = true;
        const [resposta] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith('/billing/subscribe') && r.request().method() === 'POST', { timeout: 60_000 }),
          page.getByRole('button', { name: /Pagar/ }).click(),
        ]);
        expect(resposta.status(), `resposta da assinatura de ${p.nome}`).toBe(200);
      } else {
        const [resposta] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith('/billing/pix') && r.request().method() === 'POST', { timeout: 60_000 }),
          page.getByRole('button', { name: 'Gerar QR code do Pix' }).click(),
        ]);
        expect(resposta.status(), `resposta do Pix de ${p.nome}`).toBe(200);
        const { orderId } = (await resposta.json()) as { orderId: string };
        await expect(page.getByAltText('QR code do Pix')).toBeVisible();
        // O aviso é repetido até a tela sair do pagamento: o sandbox aprova o Pix de teste sozinho, depois de um tempo.
        await expect
          .poll(async () => {
            aviso = await avisar(orderId);
            return page.getByAltText('QR code do Pix').isVisible();
          }, { timeout: 90_000, intervals: [6_000] })
          .toBe(false);
      }
      await expect(page.getByRole('heading', { name: /Escolha seu\s*plano/ })).toHaveCount(0, { timeout: 30_000 });
      const segundos = (Date.now() - inicio) / 1000;

      await page.goto('/perfil');
      const painel = page.locator('main').filter({ hasText: 'Assinatura' });
      await expect(painel.getByText(p.titulo, { exact: true })).toBeVisible();
      await expect(page.getByText(p.meio === 'pix' ? /Pago no Pix\. Vence em/ : new RegExp(`Cartão final ${E2E_MP_CARD!.slice(-4)}`))).toBeVisible();
      const texto = await page.locator('body').innerText();
      expect(texto).toContain(p.email);
      for (const outra of PESSOAS.filter((o) => o !== p)) expect(texto, `${p.nome} viu dado de ${outra.nome}`).not.toContain(outra.email);
      await page.screenshot({ path: info.outputPath(`perfil-${p.nome}-${p.largura}.png`), fullPage: true });
      const resumo = await page.evaluate(async (api) => {
        const chave = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k))!;
        const { access_token } = JSON.parse(localStorage.getItem(chave)!) as { access_token: string };
        const r = await fetch(`${api}/me/subscription`, { cache: 'no-store', headers: { Authorization: `Bearer ${access_token}` } });
        return (await r.json()) as { status?: string; plan?: string; billingCycle?: string; trialEndsAt?: string | null; billing?: Record<string, unknown> };
      }, API);
      estados[p.nome] = {
        segundos, aviso, status: resumo.status, planoEfetivo: resumo.plan, ciclo: resumo.billingCycle,
        planoPago: resumo.billing?.paidPlan, meio: resumo.billing?.paymentMethod, fimDoTeste: resumo.trialEndsAt ?? null, fimDoPeriodo: resumo.billing?.currentPeriodEnd ?? null,
      };

      if (p.meio === 'cartao') {
        // Limpeza: a assinatura de teste não fica viva no sandbox.
        await page.getByRole('button', { name: 'Cancelar assinatura' }).click();
        await page.getByRole('dialog', { name: 'Cancelar a assinatura?' }).getByRole('button', { name: 'Sim, cancelar' }).click();
        await expect(page.getByText(/Assinatura cancelada\. Seu acesso vai até/)).toBeVisible({ timeout: 30_000 });
        podeTerAssinatura = false;
      }
      // O SDK do Mercado Pago escreve no console por conta própria: vai para o relatório, sem reprovar.
      const nossos = vigia.console.filter((m) => !/mercadopago|mercadolibre|mlstatic|Content Security Policy/i.test(m));
      console.log(`${p.nome}: console do SDK do Mercado Pago: ${JSON.stringify(vigia.console.filter((m) => !nossos.includes(m)))}`);
      expect({ ...vigia, console: nossos }, `erros de ${p.nome}`).toEqual({ console: [], excecoes: [], http4xx: [], http5xx: [], rede: [] });
    } catch (erro) {
      antesDePagar.abortar(p.nome);
      await page.screenshot({ path: info.outputPath(`falha-${p.nome}.png`), mask: [page.locator('iframe'), page.locator('input')] });
      throw new Error(`${p.nome}: ${erro instanceof Error ? erro.message : String(erro)}\nVigia: ${JSON.stringify(vigia, null, 1)}`, { cause: erro });
    } finally {
      if (podeTerAssinatura) console.log(`limpeza de ${p.nome}: ${await cancelarNaApi(page)}`);
      await contexto.close();
    }
  };

  const fim = await Promise.allSettled(PESSOAS.map(assinar));
  console.log(`estados: ${JSON.stringify(estados, null, 1)}`);
  expect(fim.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as Error).message)] : []))).toEqual([]);
});
