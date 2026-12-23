"""Monta a narração a partir de frases gravadas fora daqui (Gemini TTS, no Google AI Studio), uma por arquivo.

Iguala o volume das frases, acha o tempo de cada palavra com o faster-whisper e ajusta os silêncios para a pausa pedida, sem cortar
palavra. Atualiza o reel pedido em reels/tempos.json (os outros ficam como estão) e escreve assets/audio/reels/<reel>-voz.wav, no formato que cenas.py, gerar.mjs e
mixar.py já leem. Os arquivos se chamam <ordem>-<falas>.wav (ex.: 1-ga1+ga2.wav).
Uso, em apps/video: python reels/voz_nativa.py ressaca-a assets/audio/reels/takes/gemini-aoede [velocidade]
"""
import difflib, json, re, subprocess, sys, unicodedata
from pathlib import Path
import numpy as np

SR = 48000
AQUI = Path(__file__).parent
SAIDA = AQUI.parent / 'assets' / 'audio' / 'reels'
# Pausa depois de cada fala (s): respiro curto na lista, mais longo antes da virada e do convite.
PAUSA = {'ga1': 0.22, 'ga2': 0.30, 'gb1': 0.2, 'gb2': 0.3, 'gc1': 0.25, 'gc2': 0.3, 'bar': 0.12, 'balada': 0.12, 'delivery': 0.42,
         'presente': 0.12, 'jantar': 0.12, 'vaquinha': 0.42, 'aluguel': 0.12, 'assinatura': 0.12, 'pix': 0.42,
         'virada': 0.32, 'categorias': 0.26, 'passeios': 0.28, 'lazer': 0.3, 'sobrou': 0.36, 'cta': 0}
MAX_DENTRO = 0.24  # maior silêncio dentro de uma fala ("Relaxa. O Fin Control...")


def partes(texto):
    """Divide a fala em (legenda, palavras faladas)."""
    return [(m[1] + m[3], m[2].split()) if m[1] else (m[4], [m[4]]) for m in re.finditer(r'\{([^|]+)\|([^}]+)\}(\S*)|(\S+)', texto)]


def abrir(arq, vel):
    """Uma frase a -16 LUFS, na velocidade pedida."""
    cmd = ['ffmpeg', '-hide_banner', '-nostats', '-i', str(arq), '-af']
    lufs = float(re.findall(r'I:\s+(-?[\d.]+) LUFS', subprocess.run(cmd + ['ebur128', '-f', 'null', '-'], capture_output=True, text=True, errors='replace').stderr)[-1])
    r = subprocess.run(cmd + [f'volume={-16 - lufs}dB,atempo={vel}', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32)


def simples(w):
    return re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFD', w.lower()).encode('ascii', 'ignore').decode())


def ouvir(modelo, x, palavras):
    """Tempos de cada palavra esperada, pela transcrição; o que o modelo escreve diferente é repartido no intervalo."""
    pcm = subprocess.run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-ar', '16000', '-f', 'f32le', '-'], input=x.tobytes(), capture_output=True, check=True).stdout
    segs, _ = modelo.transcribe(np.frombuffer(pcm, np.float32), language='pt', word_timestamps=True, beam_size=5)
    lidas = [w for s in segs for w in s.words]
    print('transcrição:', ''.join(w.word for w in lidas))
    marcas = [None] * len(palavras)
    casar = difflib.SequenceMatcher(None, [simples(p) for p in palavras], [simples(w.word) for w in lidas], autojunk=False)
    for tag, a0, a1, b0, b1 in casar.get_opcodes():
        if tag == 'equal':
            for k in range(a1 - a0):
                marcas[a0 + k] = [lidas[b0 + k].start, lidas[b0 + k].end, palavras[a0 + k]]
        elif a1 > a0:
            print('  difere:', palavras[a0:a1], '<-', [w.word for w in lidas[b0:b1]])
            ini = lidas[b0].start if b1 > b0 else lidas[max(0, b0 - 1)].end
            fim = lidas[b1 - 1].end if b1 > b0 else (lidas[b0].start if b0 < len(lidas) else len(x) / SR)
            pesos = np.cumsum([0] + [len(p) for p in palavras[a0:a1]]) / sum(len(p) for p in palavras[a0:a1])
            for k in range(a1 - a0):
                marcas[a0 + k] = [ini + (fim - ini) * pesos[k], ini + (fim - ini) * pesos[k + 1], palavras[a0 + k]]
    return marcas


def silencios(x):
    """Trechos calados (início, fim) em segundos, com 10 ms de resolução."""
    h = SR // 100
    e = 20 * np.log10(np.sqrt((x[:len(x) // h * h].reshape(-1, h) ** 2).mean(1)) + 1e-7)
    calado = e < np.percentile(e, 95) - 34
    b = np.flatnonzero(np.diff(np.r_[0, calado.astype(int), 0]))
    return [(i / 100, f / 100) for i, f in zip(b[::2], b[1::2]) if f - i >= 6]


def volume(x, a, b):
    """Trecho mais alto (janelas de 20 ms, percentil 90) entre a e b, em dB: separa respiração de sílaba."""
    y = x[int(a * SR):int(b * SR)]
    h = SR // 50
    return float(np.percentile(20 * np.log10(np.sqrt((y[:max(1, len(y) // h) * h].reshape(-1, min(h, len(y))) ** 2).mean(1)) + 1e-7), 90))


def main():
    nome, fonte = sys.argv[1:3]
    reel, g = nome.rsplit('-', 1)
    r = json.loads((AQUI / 'roteiro.json').read_text('utf8'))[reel]
    falas = [(f[0], partes(f[1])) for f in r['ganchos'][g] + r['corpo']]
    from faster_whisper import WhisperModel
    modelo, vel = WhisperModel('small', compute_type='int8'), float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
    blocos, marcas, t, usadas = [], [], 0.0, []
    for arq in sorted(Path(fonte).glob('*.wav')):
        ids = arq.stem.split('-', 1)[1].split('+')
        frase = abrir(arq, vel)
        marcas += [[a + t, b + t, w] for a, b, w in ouvir(modelo, frase, [p for i, itens in falas if i in ids for _, ditas in itens for p in ditas])]
        blocos += [frase, np.zeros(int(0.4 * SR), np.float32)]
        t += len(frase) / SR + int(0.4 * SR) / SR
        usadas += ids
    if usadas != [i for i, _ in falas]:
        raise SystemExit(f'frases fora do roteiro: {usadas}')
    x = np.concatenate(blocos)

    fim_de_fala, k = {}, 0
    for id_, itens in falas:
        k += sum(len(d) for _, d in itens)
        fim_de_fala[k - 1] = id_
    # O Whisper erra o começo das palavras depois de uma pausa: ali vale o som. Entre as duas palavras fica só o silêncio pedido
    # (sai também a respiração), e os outros silêncios só encolhem.
    calados, cortes = silencios(x), []
    fala = volume(x, 0, len(x) / SR)
    for i in range(1, len(marcas)):
        if i - 1 not in fim_de_fala and marcas[i - 1][2][-1] not in '.?!,:':
            continue
        sons = [f for (_, f), (prox, _) in zip(calados, calados[1:] + [(len(x) / SR, 0)]) if volume(x, f, prox) > fala - 16]
        perto = [f for f in sons if marcas[i - 1][1] - 0.12 < f < marcas[i][1]]
        antes = [a for a, f in calados if perto and (marcas[i - 1][0] + marcas[i - 1][1]) / 2 < a < perto[0]]
        if not antes:
            continue
        a, b = antes[0], perto[0]
        for (_, c), (d, _) in zip(calados, calados[1:]):
            if a < c and d < b:
                print(f'  respiração tirada antes de {marcas[i][2]}: {d - c:.2f}s, {volume(x, c, d) - fala:.0f} dB em relação à fala')
        marcas[i - 1][1], marcas[i][0] = a, b
        cortes.append((a, b, PAUSA.get(fim_de_fala[i - 1], 0.28) if i - 1 in fim_de_fala else min(b - a, MAX_DENTRO)))
    for i, m in enumerate(marcas):  # palavra espremida pelo ajuste: reparte o trecho até a próxima pontuação
        if m[1] - m[0] < 0.08:
            j = next(k for k in range(i, len(marcas)) if marcas[k][2][-1] in '.?!,:' or k in fim_de_fala)
            passos = np.cumsum([0] + [len(marcas[k][2]) for k in range(i, j + 1)])
            ini, dur = m[0], marcas[j][1] - m[0]
            for k in range(i, j + 1):
                marcas[k][:2] = [ini + dur * passos[k - i] / passos[-1], ini + dur * passos[k - i + 1] / passos[-1]]
    livres = [(a, b) for a, b in calados if not any(a < d and c < b for c, d, _ in cortes)]
    cortes += [(a, b, 0.03 if a < marcas[0][1] and b < marcas[0][1] else 0.05 if a > marcas[-1][0] else min(b - a, MAX_DENTRO)) for a, b in livres]
    cortes.sort()
    saida, mapa, pos, t = [], [(0.0, 0.0)], 0.0, 0.0
    for a, b, quer in cortes:
        saida.append(x[int(pos * SR):int(a * SR)])
        t += a - pos
        mapa.append((a, t))
        trecho, falta = x[int(a * SR):int(b * SR)], int(quer * SR)
        if len(trecho) > falta:  # guarda o fim da palavra anterior e o ataque da próxima
            m = falta // 2
            trecho = np.r_[trecho[:m] * np.linspace(1, 0.3, m), trecho[len(trecho) - (falta - m):] * np.linspace(0.3, 1, falta - m)]
        else:
            trecho = np.r_[trecho[:len(trecho) // 2], np.zeros(falta - len(trecho), np.float32), trecho[len(trecho) // 2:]]
        saida.append(trecho)
        t += quer
        mapa.append((b, t))
        pos = b
    saida.append(x[int(pos * SR):])
    mapa.append((len(x) / SR + 1e-6, t + len(x) / SR - pos))
    y = np.concatenate(saida).astype(np.float32)
    velho, novo = np.array(mapa).T

    def para(s):
        return float(np.interp(s, velho, novo))

    res, k = {'fala': 0, 'falas': {}, 'palavras': []}, 0
    for id_, itens in falas:
        for i, (legenda, ditas) in enumerate(itens):
            a, b = para(marcas[k][0]), para(marcas[k + len(ditas) - 1][1])
            if i == 0:
                res['falas'][id_] = round(a, 3)
            res['palavras'].append({'t': legenda, 'a': round(a, 3), 'b': round(b, 3), 'fim': i == len(itens) - 1})
            k += len(ditas)
    res['fala'] = round(len(y) / SR, 3)
    SAIDA.mkdir(parents=True, exist_ok=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', str(SAIDA / f'{nome}-voz.wav')], input=y.tobytes(), check=True)
    arq = AQUI / 'tempos.json'
    todos = json.loads(arq.read_text('utf8')) if arq.exists() else {}
    arq.write_text(json.dumps({**todos, nome: res}, ensure_ascii=False, indent=1) + '\n', 'utf8')
    print(nome, fonte, f"original {len(x) / SR:.1f}s, final {res['fala']}s", res['falas'])


if __name__ == '__main__':
    main()
