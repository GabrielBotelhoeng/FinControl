"""Monta a narração dos reels a partir das falas de roteiro.json.

Final: takes do Chatterbox pt-br (MIT) escolhidos por voz_chatterbox.py. Rascunho: `--rascunho` usa edge-tts só para acertar
os tempos (não publicar). Gera assets/audio/reels/<reel>-<gancho>-voz.wav e reels/tempos.json (início e fim das palavras).
Uso, em apps/video: python reels/voz.py [--rascunho]
"""
import asyncio, json, os, re, subprocess, sys
from pathlib import Path
import numpy as np

SR = 48000
AQUI = Path(__file__).parent
SAIDA = AQUI.parent / 'assets' / 'audio' / 'reels'
TAKES = SAIDA / 'takes' / os.environ.get('VOZ', 'padrao')
INICIO = 0.03  # a voz começa no quadro 0
# Parâmetros do MANUAL-REELS.md: limpa o grave, tira o abafado, dá presença, comprime e põe um ar de sala bem leve.
FILTRO = 'highpass=f=80,afftdn=nf=-25,equalizer=f=200:t=q:w=1:g=-2,equalizer=f=4000:t=q:w=1:g=3,acompressor=threshold=-18dB:ratio=3:attack=5:release=80,aecho=0.95:0.6:20:0.08'


def partes(texto):
    """Divide a fala em (legenda, palavras faladas)."""
    itens = []
    for m in re.finditer(r'\{([^|]+)\|([^}]+)\}(\S*)|(\S+)', texto):
        itens.append((m[1] + m[3], m[2].split()) if m[1] else (m[4], [m[4]]))
    return itens


async def fala(voz, item):
    import edge_tts
    texto, rate, pitch, pausa, plano = item
    itens = partes(texto)
    dito = re.sub(r'\{[^|]+\|([^}]+)\}', r'\1', texto)
    for tentativa in range(4):
        try:
            mp3, marcas = b'', []
            async for c in edge_tts.Communicate(dito, voz, rate=rate, pitch=pitch, boundary='WordBoundary').stream():
                if c['type'] == 'audio':
                    mp3 += c['data']
                elif c['type'] == 'WordBoundary':
                    marcas.append((c['offset'] / 1e7, (c['offset'] + c['duration']) / 1e7, c['text']))
            break
        except Exception:
            if tentativa == 3:
                raise
            await asyncio.sleep(1 + tentativa)
    pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', '-', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], input=mp3, capture_output=True, check=True).stdout
    x = np.frombuffer(pcm, np.float32).copy()
    alto = np.flatnonzero(np.abs(x) > 0.012)
    a, b = max(0, alto[0] - int(0.02 * SR)), min(len(x), alto[-1] + int(0.05 * SR))
    x = x[a:b]
    n = int(0.008 * SR)
    x[:n] *= np.linspace(0, 1, n)
    x[-n:] *= np.linspace(1, 0, n)
    total = sum(len(f) for _, f in itens)
    if total != len(marcas):
        raise SystemExit(f'{len(marcas)} marcas para {total} palavras em: {dito}\n{marcas}')
    palavras, k = [], 0
    for legenda, faladas in itens:
        palavras.append([legenda, marcas[k][0] - a / SR, marcas[k + len(faladas) - 1][1] - a / SR])
        k += len(faladas)
    return x, palavras, pausa, plano


def montar(nome, prontas):
    blocos, t, palavras, falas = [np.zeros(int(INICIO * SR), np.float32)], INICIO, [], {}
    for x, ps, pausa, id_ in prontas:
        falas[id_] = round(t, 3)
        for i, (w, a, b) in enumerate(ps):
            palavras.append({'t': w, 'a': round(t + max(0, a), 3), 'b': round(t + b, 3), 'fim': i == len(ps) - 1})
        blocos += [x, np.zeros(int(pausa * SR), np.float32)]
        t += (len(x) + int(pausa * SR)) / SR
    SAIDA.mkdir(parents=True, exist_ok=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-af', FILTRO, str(SAIDA / f'{nome}-voz.wav')], input=np.concatenate(blocos).tobytes(), check=True)
    print(nome, f'fala até {t:.2f}s', falas)
    return {'fala': round(t, 3), 'falas': falas, 'palavras': palavras}


def take(id_, item):
    """Take escolhido do Chatterbox (ver voz_chatterbox.py): áudio e tempos das palavras já prontos."""
    dados = json.loads((TAKES / 'escolha.json').read_text('utf8'))[id_]
    pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(TAKES / dados['arquivo']), '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(pcm, np.float32), dados['palavras'], item[4], id_


async def main():
    rascunho = '--rascunho' in sys.argv
    roteiro = {k: v for k, v in json.loads((AQUI / 'roteiro.json').read_text('utf8')).items() if k[0] != '_'}
    tempos = {}
    for nome, r in roteiro.items():
        itens = [f for g in r['ganchos'].values() for f in g] + r['corpo']
        if rascunho:
            prontas = await asyncio.gather(*(fala(r['rascunho'], [*f[1:5], f[0]]) for f in itens))
        else:
            prontas = [take(f[0], f) for f in itens]
        por_id = {p[3]: p for p in prontas}
        for g, falas in r['ganchos'].items():
            tempos[f'{nome}-{g}'] = montar(f'{nome}-{g}', [por_id[f[0]] for f in falas + r['corpo']])
    (AQUI / 'tempos.json').write_text(json.dumps(tempos, ensure_ascii=False, indent=1) + '\n', 'utf8')

asyncio.run(main())
