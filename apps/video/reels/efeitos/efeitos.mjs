/**
 * Biblioteca de efeitos dos reels. Cada efeito devolve { html, js, sons } e usa só a timeline do GSAP (`tl`), sem relógio nem
 * sorteio solto, para o HyperFrames posicionar quadro a quadro. O instante vem da palavra falada (tempos.json), nunca de segundo fixo.
 * Área segura do Instagram: x de 80 a 900, y de 290 a 1450; a legenda ocupa de 1070 a 1250.
 */
const n3 = (x) => +x.toFixed(3);
const rng = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const caixa = (e, x = '') => `left:${e.x}px;top:${e.y}px;${x}`;
const sair = (id, t) => `tl.to('#${id}',{opacity:0,scale:.7,duration:.12,ease:'power2.in'},${n3(t - 0.12)});`;
/** Traço que se desenha: pathLength=1 dispensa medir o caminho. */
const risca = (sel, t, d) => `tl.set('${sel}',{opacity:1},${n3(t)});tl.fromTo('${sel}',{strokeDashoffset:1},{strokeDashoffset:0,duration:${d},ease:'power2.inOut'},${n3(t)});`;

export const EFEITOS = {
  /** Emoji 3D (Fluent) que pula junto com a palavra e fica "respirando". */
  emoji: (e, id, t, fim) => ({
    html: `<img class="ef emoji" id="${id}" src="assets/emoji/${e.src}.png" style="${caixa(e, `width:${e.larg ?? 220}px`)}"/>`,
    js: `tl.fromTo('#${id}',{scale:0,rotation:-25,y:60,opacity:1},{scale:1,rotation:${e.gira ?? 6},y:0,duration:.3,ease:'back.out(3)'},${n3(t)});tl.to('#${id}',{y:-22,duration:.16,yoyo:true,repeat:1,ease:'power2.out'},${n3(t + 0.32)});${sair(id, fim)}`,
    sons: [['pop', t]],
  }),
  /** Emoji animado Noto (Lottie): a timeline escolhe o quadro; `ini` pula os primeiros segundos da animação. */
  lottie: (e, id, t, fim) => ({
    html: `<div class="ef emoji" id="${id}" style="${caixa(e, `width:${e.larg ?? 240}px;height:${e.larg ?? 240}px`)}"></div>`,
    js: `lottieNaTimeline('#${id}','${e.src}',${n3(t)},${n3(fim - t)},${e.ini ?? 0});tl.fromTo('#${id}',{scale:0,rotation:12,opacity:1},{scale:1,rotation:0,duration:.26,ease:'back.out(2.4)'},${n3(t)});${sair(id, fim)}`,
    sons: [['pop', t]],
    lottie: e.src,
  }),
  /** Notificação de Pix caindo; as anteriores descem para dar lugar. */
  pix: (e, id, t, fim, lista) => {
    const i = lista.indexOf(e);
    const desce = lista.slice(i + 1).map((p, k) => `tl.to('#${id}',{y:${(k + 1) * 172},scale:${1 - (k + 1) * 0.03},duration:.28,ease:'power3.out'},${n3(p.t)});`).join('');
    return {
      html: `<div class="ef pix" id="${id}" style="z-index:${i}"><img src="assets/emoji/${e.src}.png"/><div><b>Pix enviado</b><span>${e.txt}</span></div><em>${e.hora}</em></div>`,
      js: `tl.fromTo('#${id}',{y:-460,opacity:1},{y:0,duration:.34,ease:'back.out(1.3)'},${n3(t)});${desce}tl.to('#${id}',{opacity:0,x:-140,duration:.14,ease:'power2.in'},${n3(fim - 0.14)});`,
      sons: [['plim', t]],
    };
  },
  /** Seta desenhada à mão. O círculo à mão fica dentro do recorte da tela (campo `rabisco` em planos.json). */
  seta: (e, id, t, fim) => ({
    html: `<svg class="ef rabisco" id="${id}" viewBox="0 0 300 220" style="${caixa(e, `width:${e.larg ?? 300}px;transform:rotate(${e.gira ?? 0}deg)`)}"><path pathLength="1" d="M288 196C236 206 150 190 108 138C84 108 62 74 34 40"/><path pathLength="1" d="M92 36C70 40 50 38 30 32C30 54 32 76 40 98"/></svg>`,
    js: `${risca(`#${id} path:nth-child(1)`, t, 0.28)}${risca(`#${id} path:nth-child(2)`, t + 0.24, 0.16)}tl.set('#${id}',{opacity:0},${n3(fim)});`,
    sons: [['risco', t]],
  }),
  /** Lupa sobre um ponto da captura: cx, cy em px do app; z = aumento. */
  lupa: (e, id, t, fim, _l, cap) => {
    const d = e.larg ?? 320;
    return {
      html: `<div class="ef lupa" id="${id}" style="${caixa(e, `width:${d}px;height:${d}px`)}"><img src="assets/capturas/${e.src}.webp" style="width:${cap[e.src].w * e.z}px;left:${n3(d / 2 - 12 - e.cx * e.z)}px;top:${n3(d / 2 - 12 - e.cy * e.z)}px"/></div>`,
      js: `tl.set('#${id}',{opacity:1},${n3(t)});tl.fromTo('#${id}',{scale:.2,x:-260,y:60},{scale:1,x:0,y:0,duration:.36,ease:'back.out(1.5)'},${n3(t)});tl.to('#${id}',{x:14,y:-10,duration:${n3(Math.max(0.1, fim - t - 0.5))},ease:'sine.inOut'},${n3(t + 0.36)});${sair(id, fim)}`,
      sons: [['corte', t]],
    };
  },
  /** Barra do orçamento que passa do limite e fica vermelha. `limite` em fração do limite. */
  barra: (e, id, t, fim) => ({
    html: `<div class="ef barra" id="${id}" style="${caixa(e)}"><div><u id="${id}-b"></u></div><i></i><span>limite</span></div>`,
    js: `tl.fromTo('#${id}',{opacity:0,y:30},{opacity:1,y:0,duration:.12},${n3(t)});tl.fromTo('#${id}-b',{scaleX:0},{scaleX:${n3(e.limite / 1.3)},duration:.62,ease:'power2.in'},${n3(t + 0.06)});tl.set('#${id}-b',{backgroundColor:'#ff2b4a'},${n3(t + 0.62)});tl.set('#${id}',{opacity:0},${n3(fim)});`,
    sons: [['subida', t + 0.62]],
  }),
  /** Tremida com faixa e bordas vermelhas. Uma vez por reel. */
  alerta: (e, id, t, fim) => ({
    html: `<div class="ef perigo" id="${id}-p"></div><div class="ef faixa" id="${id}" style="${caixa(e)}">${e.txt}</div>`,
    js: `tl.fromTo('#${id}',{scale:1.7,opacity:0,skewX:-6,rotation:-3},{scale:1,opacity:1,skewX:-6,rotation:-3,duration:.16,ease:'expo.out'},${n3(t)});tl.fromTo('#${id}-p',{opacity:1},{opacity:.25,duration:.14,yoyo:true,repeat:3,ease:'none',immediateRender:false},${n3(t)});tl.set('#${id}-p',{opacity:0},${n3(fim)});tl.set('#${id}',{opacity:0},${n3(fim)});treme('#mundo',${n3(t)},8);`,
    sons: [['alerta', t], ['grave', t]],
  }),
  /** Tela dividida antes/depois: a divisória corre e revela o lado colorido. */
  dividida: (e, id, t, fim) => ({
    html: `<div class="ef dividida" id="${id}"><div class="sem"><b>SEM</b><p>${e.sem}</p></div><div class="com" id="${id}-c"><img src="assets/capturas/${e.src}.webp" style="top:${-e.y * 2.77}px"/><b>COM</b></div><i id="${id}-i"></i></div>`,
    js: `tl.set('#${id}',{opacity:1},${n3(t)});tl.fromTo('#${id}-c',{clipPath:'inset(0 0 0 100%)'},{clipPath:'inset(0 0 0 46%)',duration:.42,ease:'back.out(1.2)'},${n3(t + 0.12)});tl.fromTo('#${id}-i',{x:583},{x:0,duration:.42,ease:'back.out(1.2)'},${n3(t + 0.12)});tl.set('#${id}',{opacity:0},${n3(fim)});`,
    sons: [['corte', t + 0.2]],
  }),
  /** Chuva de emojis pelas laterais, com sorteio de semente fixa: não passa por cima dos números do meio. */
  chuva: (e, id, t) => {
    const r = rng(e.semente ?? 7);
    const itens = Array.from({ length: e.n ?? 24 }, (_, i) => ({ s: e.src[i % e.src.length], x: i % 2 ? 20 + r() * 190 : 830 + r() * 160, l: 90 + r() * 80, a: r() * 90 - 45, b: r() * 360 - 180, d: 0.9 + r() * 0.4 }));
    return {
      html: itens.map((p, i) => `<img class="ef" id="${id}-${i}" src="assets/emoji/${p.s}.png" style="left:${n3(p.x)}px;top:0;width:${n3(p.l)}px"/>`).join(''),
      js: itens.map((p, i) => `tl.fromTo('#${id}-${i}',{y:-220,rotation:${n3(p.a)},opacity:1},{y:2000,rotation:${n3(p.b)},duration:${n3(p.d)},ease:'power1.in'},${n3(t + i * 0.035)});`).join(''),
      sons: [['chuva', t]],
    };
  },
};

/** Junta os efeitos pedidos em efeitos/roteiro.json para um reel. */
export function montar(lista, palavras, fimReel, cap) {
  const instante = (a) => {
    const w = palavras.filter((p) => p.t === a.palavra)[(a.vez ?? 1) - 1];
    if (!w) throw new Error(`Palavra fora de tempos.json: ${a.palavra}`);
    return (a.no === 'fim' ? w.b : w.a) + (a.mais ?? 0);
  };
  const es = lista.map((e) => ({ ...e, t: Math.max(0, instante(e)), fim: e.ate ? instante(e.ate) : fimReel }));
  const out = { html: '', js: '', sons: [], lottie: new Set() };
  es.forEach((e, i) => {
    const r = EFEITOS[e.efeito](e, `ef${i}`, e.t, e.fim, es.filter((x) => x.efeito === e.efeito), cap);
    out.html += r.html; out.js += `${r.js}\n`; out.sons.push(...r.sons);
    if (r.lottie) out.lottie.add(r.lottie);
  });
  return out;
}
