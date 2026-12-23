/* global window, document */
/**
 * Folha de quadros para revisar o vídeo sem renderizar: abre a composição uma vez e fotografa os instantes pedidos.
 * Uso, em apps/video: `node scripts/quadros.mjs <arquivo.html> <pasta de saída> <t1,t2,...> [colunas]`.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [html, out, times, cols = '3'] = process.argv.slice(2);
const list = times.split(',').map(Number);
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(out, 'rodada-')); // pasta própria: quadros de rodadas antigas não entram na folha
const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: html.includes('vertical') ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 } });
page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text()));
page.on('pageerror', (e) => console.log('erro:', e.message));
await page.goto(pathToFileURL(resolve(html)).href, { waitUntil: 'load' });
await page.evaluate(async () => { await Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode().catch(() => console.error('imagem', i.src)))]); });
const files = [];
for (const [i, t] of list.entries()) {
  await page.evaluate((s) => { window.__timelines.main.seek(s, false); }, t);
  const file = `${dir}/q${String(i).padStart(2, '0')}.jpg`;
  await page.screenshot({ path: file, type: 'jpeg', quality: 90 });
  files.push(file);
}
await browser.close();
const n = Number(cols);
const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', `${dir}/q%02d.jpg`, '-frames:v', '1', '-vf', `scale=${Math.floor(1980 / n)}:-1,tile=${n}x${Math.ceil(files.length / n)}:padding=6:color=red`, `${out}/folha.png`], { encoding: 'utf8' });
if (run.error || run.status !== 0) throw new Error(`O ffmpeg não montou a folha (os quadros ficaram em ${dir}): ${run.error ?? run.stderr}`);
await rm(dir, { recursive: true });
console.log(`${files.length} quadros em ${out}/folha.png`);
