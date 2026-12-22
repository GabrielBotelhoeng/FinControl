/* global window, document */
/** Fotografa telas.html quadro a quadro e escreve RGB cru (1720x760) na saída. Uso: node reels/fotografa.mjs <tela> <quadros> */
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const [nome, n] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1720, height: 760 } });
await page.goto(new URL('telas.html', import.meta.url).href);
await page.evaluate(async (x) => { window.tela(x); await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => 0))); }, nome);
const jpgs = [];
for (let i = 0; i < Number(n); i++) {
  await page.evaluate((t) => window.ir(t), i / 30);
  jpgs.push(await page.screenshot({ type: 'jpeg', quality: 96 }));
}
await browser.close();
const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'mjpeg', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: Buffer.concat(jpgs), maxBuffer: 2 ** 31 });
if (r.status !== 0) throw new Error(String(r.stderr));
process.stdout.write(r.stdout);
