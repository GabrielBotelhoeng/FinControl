/**
 * Escreve <reel>-<gancho>.html (composição do HyperFrames, 1080x1920) a partir de planos.json e tempos.json, e reels/sons.json
 * (efeitos sonoros no tempo dos cortes, lidos por mixar.py). Os efeitos vêm de efeitos/roteiro.json. Uso, em apps/video: node reels/gerar.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { montar } from './efeitos/efeitos.mjs';

const ler = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const P = ler('planos.json');
const T = ler('tempos.json');
const EF = ler('efeitos/roteiro.json');
const CAP = ler('../assets/capturas/capturas.json');
const FPS = 30;
const q = (t) => Math.round(t * FPS) / FPS;
const n3 = (x) => +x.toFixed(3);
const U = 1.9; // px do vídeo por px do app na tela do celular

// Ângulos de câmera do celular 3D: [x, y, rotX, rotY, rotZ, escala].
const ANG = [[0, 0, 10, -26, 5, 1], [70, 40, 8, 24, -5, 1.04], [-60, 10, 14, -18, 3, 1.1], [30, 60, 6, 21, -3, 1.02]];

// Pontos da trilha própria (reels/trilha.mjs).
const marcos = (ps, ini) => {
  const h = ps.findIndex((p) => p.tipo === 'heroi');
  const l = ps.findIndex((p) => p.de === 'lazer');
  return { heroi: ini[h], volta: ini[h + 1], alerta: ini[l], fimAlerta: ini[ps.findIndex((p) => p.de === 'sobrou')], fim: ini.at(-1) };
};

const sons = {};
for (const [nome, t] of Object.entries(T)) {
  const [reel, g] = nome.split(/-(?=[^-]+$)/);
  // Reel com a voz pronta, mas ainda sem planos.
  if (!P[reel]?.ganchos[g]) { console.log(nome, 'sem planos: pulado'); continue; }
  const G = P[reel].ganchos[g];
  const ps = [...G.planos, ...P[reel].corpo];
  // Com `bpm` (trilha própria), o corte a até 55 ms de uma meia batida cai exatamente nela.
  const meia = G.bpm ? 30 / G.bpm : 0;
  const naBatida = (x) => { const g = Math.round(x / meia) * meia; return meia && Math.abs(g - x) <= 0.055 ? g : x; };
  const ini = ps.map((p, i) => (i ? q(naBatida(t.falas[p.de] + (p.mais ?? 0) - 0.066)) : 0));
  const fim = q(t.fala + 0.75);
  const html = [];
  const js = [];
  const som = [];
  const nGancho = G.planos.length;

  ps.forEach((p, i) => {
    const a = ini[i];
    const b = ini[i + 1] ?? fim;
    const d = n3(b - a);
    const id = `p${i}`;
    let dentro = '';
    // 'heroi' é o clipe 3D de reels/heroi.html, renderizado à parte em assets/clipes/heroi.mp4.
    if (['video', 'monitor', 'heroi'].includes(p.tipo)) {
      const src = p.tipo === 'heroi' ? 'heroi' : p.tipo === 'monitor' ? `mon-${p.tela}` : `v${p.src}-${Math.trunc(p.ss * 10)}`;
      dentro = `<video id="${id}-v" class="clip" src="assets/clipes/${src}.mp4" muted playsinline data-start="${n3(a)}" data-duration="${d}" data-track-index="0"></video>`;
      // `zoom` amplia a partir do topo e `chipTopo` sobe o selo: servem para não tapar rosto nem celular.
      if (p.zoom) dentro = `<div style="position:absolute;inset:0;transform:scale(${p.zoom});transform-origin:50% 0">${dentro}</div>`;
      if (p.chip) {
        dentro += `<div class="selo-g ${p.ruim ? 'ruim' : ''}" id="${id}-c"${p.chipTopo ? ` style="top:${p.chipTopo}px"` : ''}><b style="font-size:${p.chip.length > 7 ? 130 : p.chip.length > 5 ? 170 : 210}px">${p.chip}</b><span>${p.sub ?? ''}${p.emoji ? ` <i>${p.emoji}</i>` : ''}</span></div>`;
        js.push(`tl.fromTo('#${id}-c',{scale:1.9,opacity:0,rotation:${i % 2 ? 7 : -7}},{scale:1,opacity:1,rotation:${i % 2 ? 3 : -3},duration:.2,ease:'expo.out'},${n3(a + 0.07)});`);
        som.push(['pop', a + 0.1]);
      }
    } else if (p.tipo === 'fone') {
      const [x, y, rx, ry, rz, s] = ANG[p.angulo];
      const alt = CAP[p.pagina];
      dentro = `<div class="luz"></div><div class="palco3d"><div class="fone3" id="${id}-f"><div class="tela3"><img id="${id}-i" src="assets/capturas/${p.pagina}.webp" style="width:${390 * U}px;height:${n3((alt.h / alt.w) * 390 * U)}px"/><img class="barra" src="assets/capturas/${p.nav}.webp" style="width:${390 * U}px;top:${744 * U}px"/><div class="vidro"></div></div></div>`;
      js.push(`tl.fromTo('#${id}-f',{x:${x - 40},y:${y + 90},z:-120,rotationX:${rx + 8},rotationY:${ry * 1.5},rotationZ:${rz},scale:${s * 0.96}},{x:${x},y:${y},z:0,rotationX:${rx},rotationY:${ry},rotationZ:${rz},scale:${s},duration:.4,ease:'expo.out'},${n3(a)});`);
      js.push(`tl.to('#${id}-f',{rotationY:${ry * 0.62},rotationX:${rx * 0.7},z:60,duration:${n3(Math.max(0.1, d - 0.4))},ease:'none'},${n3(a + 0.4)});`);
      js.push(`tl.fromTo('#${id}-i',{y:${-p.y[0] * U}},{y:${-p.y[1] * U},duration:${n3(Math.min(1.1, d))},ease:'power2.inOut'},${n3(a)});`);
      if (p.card) {
        const c = p.card;
        const [cx, cy, cw, ch] = c.rect;
        const k = c.larg / cw;
        const folha = CAP[c.src];
        const anel = c.rabisco ? `<svg class="circulo" id="${id}-a" viewBox="0 0 300 100" preserveAspectRatio="none" style="left:${n3(c.anel[0] * k - 14)}px;top:${n3(c.anel[1] * k - 14)}px;width:${n3(c.anel[2] * k + 28)}px;height:${n3(c.anel[3] * k + 28)}px"><path pathLength="1" d="M40 18C110 -4 262 -2 288 40C308 84 190 104 96 96C18 90 -10 52 26 24C48 8 96 4 150 6"/></svg>` : c.anel ? `<div class="anel ${c.ruim ? 'ruim' : ''}" id="${id}-a" style="left:${n3(c.anel[0] * k)}px;top:${n3(c.anel[1] * k)}px;width:${n3(c.anel[2] * k)}px;height:${n3(c.anel[3] * k)}px"></div>` : '';
        dentro += `<div class="card3" id="${id}-k" style="left:${504 - c.larg / 2}px;top:${c.top}px;width:${c.larg}px;height:${n3(ch * k)}px"><img src="assets/capturas/${c.src}.webp" style="width:${n3(folha.w * k)}px;left:${n3(-cx * k)}px;top:${n3(-cy * k)}px"/>${anel}</div>`;
        const lado = p.angulo % 2 ? -1 : 1;
        js.push(`tl.fromTo('#${id}-k',{z:240,y:180,rotationY:${40 * lado},rotationX:-14,opacity:0,scale:.7},{z:240,y:0,rotationY:${9 * lado},rotationX:3,opacity:1,scale:.82,duration:.42,ease:'back.out(1.5)'},${n3(a + 0.12)});`);
        js.push(`tl.to('#${id}-k',{rotationY:${-5 * lado},z:270,duration:${n3(Math.max(0.1, d - 0.54))},ease:'none'},${n3(a + 0.54)});`);
        som.push(['cartao', a + 0.2]);
        if (c.anel) {
          const em = Math.min(c.anelEm, d - 0.3);
          if (c.rabisco) js.push(`tl.set('#${id}-a path',{opacity:1},${n3(a + em)});tl.fromTo('#${id}-a path',{strokeDashoffset:1},{strokeDashoffset:0,duration:.36,ease:'power2.inOut'},${n3(a + em)});`);
          else js.push(`tl.fromTo('#${id}-a',{scale:1.35,opacity:0},{scale:1,opacity:1,duration:.22,ease:'back.out(2.2)'},${n3(a + em)});`);
          som.push([c.rabisco ? 'risco' : c.ruim ? 'erro' : 'clique', a + em]);
        }
      }
      dentro += '</div>';
      if (p.conta) {
        const c = p.conta;
        dentro += `<div class="conta ${c.ruim ? 'ruim' : ''}" id="${id}-n"><b>${c.pre ?? ''}<u id="${id}-u">${c.ate}</u>${c.pos ?? ''}</b><span>${c.sub}</span></div>`;
        // Preso a uma palavra, o contador só aparece quando ela é falada, para não ficar parado no zero.
        const w = c.palavra && t.palavras.find((x) => x.t === c.palavra);
        // `fixo` já entra no valor final, sem contar, quando o cartão ao lado mostra o mesmo número.
        const [ci, cd] = w ? [w.a, Math.min(1.2, w.b - w.a)] : [a + 0.15, c.fixo ? 0.1 : 0.7];
        js.push(`tl.fromTo('#${id}-n',{y:-70,opacity:0,scale:.8},{y:0,opacity:1,scale:1,duration:.25,ease:'back.out(1.8)'},${n3(w ? ci - 0.05 : a + 0.1)});`);
        if (!c.fixo) js.push(`conta('#${id}-u',${c.ate},${n3(ci)},${n3(cd)});`);
        som.push([w ? 'caixa' : 'moeda', ci + cd - 0.1]);
      }
    } else {
      dentro = `<div class="luz forte"></div><div class="palco3d"><div class="fone3" id="${id}-f" style="opacity:.55"><div class="tela3"><img src="assets/capturas/painel.webp" style="width:${390 * U}px"/><div class="vidro"></div></div></div></div>
<div class="fim"><div class="marca3" id="${id}-m"><img src="assets/logo.svg"/>Fin<b>Control</b></div><h2 id="${id}-h">${p.frase.map((x, k) => `<span class="${k ? 'lima' : ''}">${x}</span>`).join('<br/>')}</h2><div class="btn" id="${id}-b">Testa grátis<i class="onda" id="${id}-o"></i><img class="toque" id="${id}-t" src="assets/emoji/dedo.png"/></div><div class="url" id="${id}-l">fincontrol-gb.vercel.app</div></div><div class="nota">Telas reais da demo aberta, com dados de exemplo</div>`;
      js.push(`tl.fromTo('#${id}-f',{y:900,rotationX:30,rotationY:-30,rotationZ:6,scale:.95},{y:560,rotationX:12,rotationY:-16,rotationZ:4,scale:1.05,duration:.6,ease:'expo.out'},${n3(a)});`);
      js.push(`tl.to('#${id}-f',{rotationY:10,duration:${n3(d - 0.6)},ease:'none'},${n3(a + 0.6)});`);
      [['m', 0.02], ['h', 0.14], ['b', 0.34], ['l', 0.75]].forEach(([k, o]) => js.push(`tl.fromTo('#${id}-${k}',{y:90,scale:.7,opacity:0},{y:0,scale:1,opacity:1,duration:.28,ease:'back.out(1.9)'},${n3(a + o)});`));
      js.push(`tl.to('#${id}-b',{scale:1.09,duration:.16,yoyo:true,repeat:${Math.max(1, Math.floor((d - 1.2) / 0.32) * 2 - 1)},ease:'power1.inOut'},${n3(a + 1)});`);
      const toque = t.palavras.find((x) => x.t.startsWith('grátis'))?.a ?? a + 1;
      js.push(`tl.fromTo('#${id}-t',{y:120,opacity:0},{y:30,opacity:1,duration:.2,ease:'power2.out'},${n3(toque - 0.1)});tl.to('#${id}-t',{y:-6,duration:.12,yoyo:true,repeat:5,ease:'power1.inOut'},${n3(toque + 0.12)});tl.fromTo('#${id}-o',{scale:.2,opacity:1},{scale:3,opacity:0,duration:.5,ease:'power2.out'},${n3(toque + 0.24)});`);
      som.push(['pop', a + 0.36], ['clique', toque + 0.24]);
    }
    html.push(`<div class="plano${i < nGancho ? ' gancho' : ''}" id="${id}" style="z-index:${i + 1};${i ? 'opacity:0' : ''}"><div class="cam" id="${id}-z">${dentro}</div></div>`);
    if (i) js.push(`tl.set('#${id}',{opacity:1},${n3(a)});`);
    if (i + 1 < ps.length) js.push(`tl.set('#${id}',{opacity:0},${n3(b)});`);
    // Zoom punch, tremor só nos impactos e dolly até o corte.
    const forte = i === 0 || p.virada || p.ruim || p.tipo === 'fim' || p.treme;
    js.push(`tl.fromTo('#${id}-z',{scale:${forte ? 1.16 : 1.1}},{scale:1.005,duration:.2,ease:'expo.out'},${n3(a)});`);
    js.push(`tl.to('#${id}-z',{scale:${n3(1.005 + 0.03 * d)},duration:${n3(Math.max(0.05, d - 0.2))},ease:'none'},${n3(a + 0.2)});`);
    if (forte) js.push(`treme('#${id}-z',${n3(a)},${p.treme ? Math.round(d * 30) : 8});`);
    if (i) som.push([p.virada ? 'impacto' : forte ? 'grave' : 'corte', a, i]);
    if (p.virada || p.tipo === 'fim') js.push(`tl.fromTo('#flash',{opacity:.9},{opacity:0,duration:.13,ease:'power2.out',immediateRender:false},${n3(a)});`);
    if (p.virada || p.tipo === 'heroi') som.push(['subida', a]);
    if (p.ruim && p.tipo === 'video') js.push(`tl.set('#rgb',{opacity:.55},${n3(a)});tl.set('#rgb',{opacity:0},${n3(a + 0.1)});`);
  });
  som.push(['impacto', 0]);
  if (g === 'b') som.push(['alarme', 0]);

  // Gancho no topo, do quadro 0 até a dor.
  const fimPov = ini[nGancho];
  html.push(`<div id="pov">${G.pov.map((x) => `<span>${x}</span>`).join('<br/>')}</div>`);
  js.push(`tl.fromTo('#pov',{scale:1.18},{scale:1,duration:.22,ease:'expo.out'},0);tl.to('#pov',{opacity:0,y:-60,duration:.12,ease:'power2.in'},${n3(fimPov - 0.12)});`);

  // Legendas: até 3 palavras e 17 letras por vez, a palavra falada em limão.
  const grupos = [];
  let at = [];
  for (const w of t.palavras) {
    if (at.length === 3 || [...at, w].map((x) => x.t).join(' ').length > 17) { grupos.push(at); at = []; }
    at.push(w);
    if (w.fim || /[.?!,]$/.test(w.t)) { grupos.push(at); at = []; }
  }
  if (at.length) grupos.push(at);
  html.push('<div id="legendas">');
  // No plano herói, `legendas` dá o centro (y) de cada legenda no começo e no fim dela, para não cobrir os textos do app; o padrão é 1160.
  const h = ps.findIndex((p) => p.legendas);
  const alturas = [...(ps[h]?.legendas ?? [])];
  grupos.forEach((gr, k) => {
    const a = k ? Math.max(0, gr[0].a - 0.03) : 0;
    const prox = grupos[k + 1]?.[0].a - 0.03 || fim;
    const b = Math.min(prox, gr.at(-1).b + 0.35);
    const [y, yFim] = (h >= 0 && gr.at(-1).a >= ini[h] && gr[0].a < ini[h + 1] && alturas.shift()) || [];
    const estilo = [k && 'opacity:0', y && `top:${y - 1160}px;bottom:${1160 - y}px`].filter(Boolean).join(';');
    html.push(`<div class="leg" id="l${k}" ${estilo ? `style="${estilo}"` : ''}>${gr.map((w, m) => `<span id="l${k}-${m}">${w.t.replace(/^\{|\}$/g, '')}</span>`).join(' ')}</div>`);
    js.push(`tl.set('#l${k}',{opacity:1},${n3(a)});tl.set('#l${k}',{opacity:0},${n3(b)});tl.fromTo('#l${k}',{scale:.82},{scale:1,duration:.12,ease:'back.out(2.5)'},${n3(a)});`);
    if (y !== yFim) js.push(`tl.fromTo('#l${k}',{y:0},{y:${yFim - y},duration:${n3(b - a)},ease:'none'},${n3(a)});`);
    gr.forEach((w, m) => {
      const s = m ? w.a - 0.02 : a;
      js.push(`tl.set('#l${k}-${m}',{backgroundColor:'#c8f24b',color:'#0b0e06',textShadow:'none',webkitTextStroke:'0px #000'},${n3(s)});tl.fromTo('#l${k}-${m}',{scale:.92},{scale:1.06,duration:.09,ease:'power2.out'},${n3(s)});`);
      if (gr[m + 1]) js.push(`tl.set('#l${k}-${m}',{backgroundColor:'rgba(0,0,0,0)',color:'#fff',textShadow:'0 6px 18px rgba(0,0,0,.75)',webkitTextStroke:'14px #0b0e06',scale:1},${n3(gr[m + 1].a - 0.02)});`);
    });
  });
  html.push('</div>');

  const ef = montar(EF[nome] ?? [], t.palavras, fim, CAP);
  js.push(ef.js);
  som.push(...ef.sons);
  const dados = Object.fromEntries([...ef.lottie].map((u) => [u, ler(`../assets/emoji/noto-${u}.json`)]));

  writeFileSync(new URL(`../${nome}.html`, import.meta.url), `<!doctype html>
<!-- Gerado por reels/gerar.mjs: não editar à mão. -->
<html lang="pt-BR"><head><meta charset="utf-8"/><title>FinControl: ${nome}</title>
<link rel="stylesheet" href="reels/estilo.css"/><link rel="stylesheet" href="reels/efeitos/efeitos.css"/><script src="assets/lottie.min.js"></script><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.1/dist/gsap.min.js"></script></head>
<body><div id="palco" data-composition-id="main" data-start="0" data-duration="${n3(fim)}" data-width="1080" data-height="1920">
<div id="mundo">${html.join('\n')}
<div id="efeitos">${ef.html}</div></div>
<div id="rgb"></div><div id="vinheta"></div><div id="grao"></div><div id="flash"></div><img id="loop" src="assets/clipes/loop-${nome}.jpg"/>
</div><script>
const tl = gsap.timeline({ paused: true });
const conta = (s, ate, em, d) => { const o = { v: 0 }, e = document.querySelector(s); tl.fromTo(o, { v: 0 }, { v: ate, duration: d, ease: 'power3.out', onUpdate: () => { e.textContent = Math.round(o.v).toLocaleString('pt-BR'); } }, em); };
const rnd = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
const treme = (s, em, n) => { for (let i = 0; i < n; i++) { const k = n > 8 ? 0.6 : 1 - i / n; tl.set(s, { x: rnd(i + em) * 9 * k, y: rnd(i + em + 50) * 9 * k, rotation: rnd(i + em + 90) * 0.5 * k }, em + i / 30); } tl.set(s, { x: 0, y: 0, rotation: 0 }, em + n / 30); };
for (let f = 0; f < ${Math.round(fim * FPS)}; f++) tl.set('#grao', { backgroundPosition: Math.round(rnd(f) * 256) + 'px ' + Math.round(rnd(f + 0.5) * 256) + 'px' }, f / 30);
const LOTTIE = ${JSON.stringify(dados)};
// O HyperFrames posiciona todo Lottie registrado pelo tempo do vídeo inteiro; fora do registro, quem manda é a timeline (pelo setter).
lottie.getRegisteredAnimations = () => [];
const lottieNaTimeline = (s, u, em, d, ini) => { const an = lottie.loadAnimation({ container: document.querySelector(s), renderer: 'svg', loop: false, autoplay: false, animationData: LOTTIE[u] }); const n = an.totalFrames - 1; let f = ini * an.frameRate; an.goToAndStop(f, true); const o = { get f() { return f; }, set f(v) { f = v; an.goToAndStop(v % n, true); } }; tl.fromTo(o, { f: ini * an.frameRate }, { f: (ini + d) * an.frameRate, duration: d, ease: 'none' }, em); };
${js.join('\n')}
// Loop: os 5 últimos quadros emendam no primeiro.
tl.fromTo('#loop', { opacity: 0, scale: 1.12 }, { opacity: 1, scale: 1, duration: 0.16, ease: 'power2.in' }, ${n3(fim - 0.2)});
tl.set({}, {}, ${n3(fim)});
window.__timelines = window.__timelines || {}; window.__timelines.main = tl;
</script></body></html>
`);
  sons[nome] = { duracao: n3(fim), virada: ini[ps.findIndex((p) => p.virada)], trilha: P[reel].trilha, ...(G.bpm && { bpm: G.bpm, marcos: marcos(ps, ini) }), sons: som.map(([s, a]) => [s, n3(a)]).sort((x, y) => x[1] - y[1]) };
  console.log(nome, `${fim.toFixed(2)}s`, `${ps.length} planos`, `corte médio ${(fim / ps.length).toFixed(2)}s`);
}
writeFileSync(new URL('sons.json', import.meta.url), `${JSON.stringify(sons, null, 1)}\n`);
