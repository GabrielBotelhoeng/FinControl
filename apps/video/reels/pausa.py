"""Abre uma pausa na narração pronta (silêncio entre duas palavras) e desloca tempos.json junto. A voz em si não muda.
Uso, em apps/video: python reels/pausa.py ressaca-a Restaurante, 1.6
"""
import json
import sys
import wave
from pathlib import Path

nome, palavra, seg = sys.argv[1], sys.argv[2], float(sys.argv[3])
arq = Path('reels/tempos.json')
todos = json.loads(arq.read_text(encoding='utf8'))
t = todos[nome]
if t.get('pausas', {}).get(palavra):
    raise SystemExit(f'{nome} já tem pausa antes de "{palavra}": rode voz_nativa.py antes de repetir.')
i = next(k for k, p in enumerate(t['palavras']) if p['t'] == palavra)
corte = (t['palavras'][i - 1]['b'] + t['palavras'][i]['a']) / 2

wav = Path(f'assets/audio/reels/{nome}-voz.wav')
with wave.open(str(wav)) as w:
    par, dados = w.getparams(), w.readframes(w.getnframes())
passo = par.sampwidth * par.nchannels
meio = round(corte * par.framerate) * passo
with wave.open(str(wav), 'wb') as w:
    w.setparams(par)
    w.writeframes(dados[:meio] + bytes(round(seg * par.framerate) * passo) + dados[meio:])

t['fala'] = round(t['fala'] + seg, 3)
t['falas'] = {k: round(v + seg, 3) if v > corte else v for k, v in t['falas'].items()}
for p in t['palavras']:
    if p['a'] > corte:
        p['a'], p['b'] = round(p['a'] + seg, 3), round(p['b'] + seg, 3)
t.setdefault('pausas', {})[palavra] = seg
arq.write_text(json.dumps(todos, ensure_ascii=False, indent=1), encoding='utf8')
print(f'pausa de {seg}s em {corte:.2f}s; fala agora com {t["fala"]}s')
