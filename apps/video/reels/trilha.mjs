/**
 * Trilha própria do reel, sintetizada por código: sem gravação, sample ou licença de terceiros.
 * Usa o sintetizador da skill motion-reel (na pasta do usuário) e os cortes de sons.json, que já caem na grade de meia batida.
 * Uso, em apps/video: node reels/trilha.mjs ressaca-a   (grava assets/audio/reels/trilha-ressaca-a.wav)
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const nome = process.argv[2];
const d = JSON.parse(readFileSync(new URL('./sons.json', import.meta.url), 'utf8'))[nome];
if (!d?.bpm) throw new Error(`${nome} não tem bpm em planos.json`);
// O sintetizador sorteia a fase dos osciladores: com semente fixa, a mesma trilha sai sempre igual.
let s = 29;
Math.random = () => (s = (s * 16807) % 2147483647) / 2147483647;
const { trilha } = await import(pathToFileURL(join(homedir(), '.claude/skills/motion-reel/kit/synth.mjs')).href);

const T = trilha({ bpm: d.bpm, dur: d.duracao, seed: 29, eco: 0.16 });
const b = (t) => Math.round((t / T.B) * 2) / 2; // segundo -> meia batida mais próxima
const [virada, heroi, volta, alerta, fimAlerta, cta, fim] = [d.virada, d.marcos.heroi, d.marcos.volta, d.marcos.alerta, d.marcos.fimAlerta, d.marcos.fim, d.duracao].map(b);
const acordes = (a, z, seq, f) => { for (let t = a, i = 0; t < z; t += 4, i++) f(t, Math.min(4, z - t), seq[i % seq.length]); };
const base = (a, z, seq, { arp = 0.07, g = 1, h16 = true } = {}) => {
  T.groove(a, z, { g, hats16: h16 });
  acordes(a, z, seq, (t, n, c) => {
    T.pad(t, n, T.CH[c], 0.05, 0.05);
    for (let k = 0.5; k < n; k++) T.bass(t + k, T.RAIZ[c], 0.26);
    T.arp(t, T.CH[c], { g: arp, beats: Math.floor(n) });
  });
};

// 1. Ressaca: menor, seca, com relógio; o último tempo antes da virada fica mudo.
T.impact(0);
for (let t = 0; t < virada - 1; t++) { T.kick(t, 0.8); T.hat(t + 0.5, 0.7); if (t % 2) T.clap(t, 0.5); T.tick(t + 0.25, 0.12); T.tick(t + 0.75, 0.12); }
acordes(0, virada - 1, ['Dm', 'Bb', 'Am'], (t, n, c) => { T.pad(t, n, T.CH[c], 0.045, 0.03); for (let k = 0; k < n; k += 1.5) T.bass(t + k, T.RAIZ[c], 0.24, 0.6); });
T.riser(virada - 5, virada - 0.5, 1.8);
// 2. Virada e plano herói: golpe, tudo abre e respira, sobe de novo até o app.
T.impact(virada);
acordes(virada, heroi, ['F'], (t, n, c) => T.pad(t, n, T.CH[c], 0.07, 0.07, 0.05));
T.impact(heroi, 0.9);
acordes(heroi, volta, ['F', 'C'], (t, n, c) => { T.pad(t, n, [...T.CH[c], T.CH[c][0] + 12], 0.07, 0.08, 0.15); T.bass(t, T.RAIZ[c], 0.17, n); T.arp(t, T.CH[c], { g: 0.16, bright: 0.55, beats: Math.floor(n), oct: 24 }); });
T.riser(volta - 4, volta, 2);
T.rufar(volta - 1, volta, 0.5);
// 3. App: groove maior; para no susto do "Estourou" e volta.
T.impact(volta, 0.8);
base(volta, alerta, ['F', 'C', 'Dm', 'Bb']);
for (let t = alerta; t < fimAlerta - 0.5; t++) { T.thud(t, 0.6); T.tick(t + 0.5, 0.2); }
T.impact(fimAlerta, 0.7);
base(fimAlerta, cta, ['Bb', 'C'], { arp: 0.08 });
// 4. Chamada: groove cheio até o corte do loop.
T.impact(cta);
base(cta, fim, ['F', 'C'], { arp: 0.1 });
const saida = new URL(`../assets/audio/reels/trilha-${nome}.wav`, import.meta.url);
T.salvar(saida);
console.log(`trilha de ${d.duracao}s a ${d.bpm} BPM em assets/audio/reels/trilha-${nome}.wav`);
