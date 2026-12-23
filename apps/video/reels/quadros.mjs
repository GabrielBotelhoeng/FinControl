/* global window, document */
/** Folha de quadros de um reel sem renderizar. Uso: node reels/quadros.mjs <reel.html> <saída.jpg> t1,t2,... [colunas] */
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const [html, out, ts, cols = '6'] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'msedge', args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
page.on('pageerror', (e) => console.log('erro:', e.message));
await page.goto(new URL(`../${html}`, import.meta.url).href);
await page.evaluate(() => document.fonts.ready);
const jpg = [];
for (const t of ts.split(',').map(Number)) {
  await page.evaluate(async (s) => {
    window.__timelines.main.seek(s, false);
    for (const v of document.querySelectorAll('video')) {
      const a = Number(v.dataset.start);
      if (s >= a && s < a + Number(v.dataset.duration)) await new Promise((ok) => { v.onseeked = ok; v.currentTime = s - a + 0.001; setTimeout(ok, 2500); });
    }
  }, t);
  jpg.push(await page.screenshot({ type: 'jpeg', quality: 90 }));
}
await browser.close();
const n = Number(cols);
const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'mjpeg', '-i', '-', '-frames:v', '1', '-vf', `scale=${Math.floor(1800 / n)}:-1,tile=${n}x${Math.ceil(jpg.length / n)}:padding=4`, out], { input: Buffer.concat(jpg) });
if (run.error || run.status !== 0) throw new Error(`O ffmpeg não montou ${out}: ${run.error ?? run.stderr}`);
