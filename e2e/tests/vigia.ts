import type { Page } from '@playwright/test';

/** Tudo o que deu errado numa página durante o teste, para conferir no fim em vez de só olhar a tela. */
export type Vigia = { console: string[]; excecoes: string[]; http4xx: string[]; http5xx: string[]; rede: string[] };

/** Tira ids e parâmetros da URL: o relatório não deve levar dados da conta. */
const limpa = (url: string) => url.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id');

export function vigiar(page: Page, dominios: RegExp = /localhost/): Vigia {
  const v: Vigia = { console: [], excecoes: [], http4xx: [], http5xx: [], rede: [] };
  page.on('console', (m) => {
    if (m.type() === 'error') v.console.push(`${limpa(page.url())}: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => v.excecoes.push(`${limpa(page.url())}: ${e.message.slice(0, 300)}`));
  page.on('response', (r) => {
    if (!dominios.test(new URL(r.url()).host) || r.status() < 400) return;
    (r.status() >= 500 ? v.http5xx : v.http4xx).push(`${r.request().method()} ${limpa(r.url())} ${r.status()}`);
  });
  page.on('requestfailed', (r) => {
    const erro = r.failure()?.errorText ?? '';
    // Trocar de tela cancela as buscas em andamento: não é falha.
    if (dominios.test(new URL(r.url()).host) && !erro.includes('ERR_ABORTED')) v.rede.push(`${r.method()} ${limpa(r.url())} ${erro}`);
  });
  return v;
}

export const SEM_ERROS: Vigia = { console: [], excecoes: [], http4xx: [], http5xx: [], rede: [] };

/** Todos esperam o último chegar e seguem juntos: sem isso, os "simultâneos" se espalham no tempo. */
export function largada(total: number): () => Promise<void> {
  let faltam = total;
  let abrir!: () => void;
  const portao = new Promise<void>((resolve) => (abrir = resolve));
  return () => {
    if (--faltam === 0) abrir();
    return portao;
  };
}
