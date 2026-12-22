/* global window, document, gsap */
/** Ajudantes das duas composições (16:9 e 9:16). Tudo é função do tempo da linha do tempo: nada de relógio ou sorteio. */
(() => {
const CAP = 'assets/capturas/';
const $ = (sel) => document.querySelector(sel);
const palco = () => document.getElementById('palco');

/** Recorte de uma captura real: região (x, y, w, h) em px do CSS do app, ampliada `s` vezes. `largura` = largura da captura. */
function recorte(id, img, [x, y, w, h], s, { largura = 390, raio = 20, pai = palco(), dentro = '' } = {}) {
  const el = document.createElement('div');
  el.id = id;
  el.className = 'rec';
  el.style.cssText = `width:${w * s}px;height:${h * s}px;border-radius:${raio * s}px`;
  const imgs = (Array.isArray(img) ? img : [img])
    .map((n, i) => `<img class="q${i}" alt="" src="${CAP}${n}.webp" style="width:${largura * s}px;left:${-x * s}px;top:${-y * s}px">`)
    .join('');
  el.innerHTML = imgs + dentro;
  pai.append(el);
  return el;
}

/** Página dentro do celular: a captura comprida rola por baixo da barra de navegação real. */
function pagina(tela, id, img, barra) {
  const el = document.createElement('div');
  el.id = id;
  el.className = 'pg';
  el.innerHTML = `<img class="corpo" alt="" src="${CAP}${img}.webp">${barra ? `<img class="barra" alt="" src="${CAP}${barra}.webp">` : ''}`;
  tela.append(el);
  return el;
}

/** Separa um título em palavras, para a entrada palavra a palavra. */
function palavras(sel) {
  for (const el of document.querySelectorAll(sel)) {
    for (const node of [...el.querySelectorAll('.l')]) {
      const forte = node.dataset.forte;
      node.innerHTML = node.textContent.trim().split(' ').map((p) => `<span class="p">${forte ? `<b>${p}</b>` : p}</span>`).join(' ');
    }
  }
}

function linha() {
  const tl = gsap.timeline({ paused: true, defaults: { ease: 'expo.out' } });
  const api = {
    tl,
    /** Título: palavra por palavra, saindo do desfoque; depois fica parado. */
    titulo(sel, t, passo = 0.07) {
      tl.set(sel, { opacity: 1 }, t);
      tl.fromTo(`${sel} .p`, { opacity: 0, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0px)', duration: 0.3, stagger: passo, ease: 'power2.out' }, t);
    },
    some(sel, t, d = 0.22) {
      tl.to(sel, { opacity: 0, filter: 'blur(8px)', duration: d, ease: 'power2.in' }, t);
    },
    /** Cartão que chega de um lado e assenta. */
    chega(sel, t, de, para, d = 0.6, ease = 'expo.out') {
      tl.fromTo(sel, { opacity: 0, ...de }, { ...para, duration: d, ease }, t);
      tl.fromTo(sel, { opacity: 0 }, { opacity: 1, duration: 0.12, ease: 'none' }, t);
    },
    /** Um mundo novo se abre em círculo a partir de um ponto (o toque na tela). */
    abre(sel, t, x, y, d = 0.7) {
      tl.set(sel, { opacity: 1 }, t);
      tl.fromTo(sel, { clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(2300px at ${x}px ${y}px)`, duration: d, ease: 'power2.inOut' }, t);
    },
    /** Troca de página dentro do celular: a nova entra pela direita, por cima. */
    troca(de, para, t) {
      tl.set(para, { opacity: 1 }, t);
      tl.fromTo(para, { x: 390 }, { x: 0, duration: 0.4, ease: 'expo.out' }, t);
      tl.to(de, { x: -110, duration: 0.4, ease: 'expo.out' }, t);
      tl.set(de, { opacity: 0 }, t + 0.41);
    },
    /** Dedo: chega no ponto, encosta e solta. O efeito do toque acontece em `t`. */
    toque(sel, t, x, y) {
      tl.fromTo(sel, { x: x - 27 + 40, y: y - 27 + 70, scale: 1.25, opacity: 0 }, { x: x - 27, y: y - 27, opacity: 1, duration: 0.35, ease: 'power3.out' }, t - 0.42);
      tl.to(sel, { scale: 0.8, duration: 0.07, ease: 'power2.in' }, t - 0.07);
      tl.to(sel, { scale: 1.25, opacity: 0, duration: 0.25, ease: 'power2.out' }, t + 0.04);
    },
    /** Legendas a partir do ROTEIRO: cada frase divide o tempo da fala pelo tamanho do texto. */
    legendas(falas, { top, fonte, recuo, fim }) {
      falas.forEach((f, i) => {
        const total = f.legendas.reduce((s, g) => s + g.length, 0);
        const limite = Math.min(falas[i + 1]?.inicio ?? fim, f.inicio + f.duracao + 0.9) - 0.08;
        let t = f.inicio;
        f.legendas.forEach((g, j) => {
          const el = document.createElement('div');
          el.className = 'legenda';
          el.id = `leg-${i}-${j}`;
          el.style.cssText = `top:${top}px;font-size:${fonte}px;line-height:1.3;z-index:90`;
          el.innerHTML = `<span style="padding:${recuo}">${g}</span>`;
          palco().append(el);
          const ate = j === f.legendas.length - 1 ? limite : t + (f.duracao * g.length) / total;
          tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.1, ease: 'none' }, t);
          tl.to(el, { opacity: 0, duration: 0.08, ease: 'none' }, ate - 0.08);
          tl.set(el, { opacity: 0, visibility: 'hidden' }, ate);
          t = ate;
        });
      });
    },
    /** Conta de 0 até o saldo real da demo, em centavos. */
    conta(sel, centavos, t, d) {
      const v = { n: 0 };
      const escreve = () => {
        const n = Math.round(v.n);
        $(`${sel} b`).textContent = Math.floor(n / 100).toLocaleString('pt-BR');
        $(`${sel} i`).textContent = `,${String(n % 100).padStart(2, '0')}`;
      };
      escreve();
      tl.to(v, { n: centavos, duration: d, ease: 'power3.out', onUpdate: escreve }, t);
    },
  };
  return api;
}
window.Video = { recorte, pagina, palavras, linha, $ };
})();
