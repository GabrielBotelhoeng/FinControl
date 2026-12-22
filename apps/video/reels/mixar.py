"""Mixa os reels: voz, trilha com ducking e efeitos nos cortes, a -14 LUFS e -1 dBTP, e junta ao vídeo mudo.

Saída: docs/equipe/video/v2/<reel>.mp4 (narrado) e <reel>-so-legendas.mp4. Uso: python reels/mixar.py <pasta dos vídeos mudos>
A trilha é alinhada para o "drop" cair na virada (a revelação do app).
"""
import json, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np

AQUI = Path(__file__).parent
SONS = AQUI.parent / 'assets' / 'audio' / 'reels'
DESTINO = AQUI.parents[2] / 'docs' / 'equipe' / 'video' / 'v2'
SR = 48000
# nome: ([arquivos em rodízio], ganho dB, começa no pico?) ; o pico do efeito cai no corte
FX = {'corte': (['s166', 's1491', 's1490'], -13), 'grave': (['s2299'], -9), 'impacto': (['s1143'], -5), 'subida': (['s1492'], -11), 'pop': (['s2358', 's2364'], -16),
      'cartao': (['s1489'], -17), 'clique': (['s2356'], -14), 'erro': (['s948'], -17), 'moeda': (['s1993'], -15), 'alarme': (['s1003'], -17)}


def ler(p, canais=2):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(p), '-ac', str(canais), '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.float32).reshape(-1, canais).copy()


def db(x):
    return 10 ** (x / 20)


def rms(x):
    return 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)


def drop(m):
    """Instante em que a trilha abre: maior salto de energia entre os 2 s de antes e os 2 s de depois, dos 6 aos 45 s."""
    h = SR // 50
    e = 20 * np.log10(np.sqrt((m[:len(m) // h * h].mean(1).reshape(-1, h) ** 2).mean(1)) + 1e-5)
    k = max(range(300, min(2250, len(e) - 100)), key=lambda i: e[i:i + 100].mean() - e[i - 100:i].mean())
    k = max(range(k - 25, k + 25), key=lambda i: e[i:i + 3].mean() - e[i - 5:i - 1].mean())
    return k / 50


def medir(p):
    s = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(p), '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True, errors='replace').stderr
    s = s[s.rfind('Summary'):]
    return {k: float(re.search(rf'{r}:\s+(-?[\d.]+)', s)[1]) for k, r in (('LUFS', 'I'), ('LRA', 'LRA'), ('pico dBTP', 'Peak'))}


def reel(nome, d, mudos):
    n = int(d['duracao'] * SR)
    voz = np.zeros((n, 2), np.float32)
    v = ler(SONS / f'{nome}-voz.wav')[:n]
    voz[:len(v)] = v
    ativo = np.abs(voz[:, 0]) > 0.02
    voz *= db(-17 - rms(voz[ativo]))
    m = ler(SONS / f"m{d['trilha']}.mp3")
    ini = int((drop(m) - d['virada']) * SR)
    m = np.pad(m, ((max(0, -ini), n), (0, 0)))[max(0, ini):][:n]
    v0 = int(d['virada'] * SR)
    # A introdução fica audível no celular e o drop abre 3 dB acima dela.
    m[:v0] *= db(-23 - rms(m[:v0]))
    m[v0:] *= db(-20 - rms(m[v0:]))
    fx, conta = np.zeros((n, 2), np.float32), {}
    for s, t in d['sons']:
        arqs, g = FX[s]
        conta[s] = conta.get(s, -1) + 1
        x = ler(SONS / f'{arqs[conta[s] % len(arqs)]}.mp3')
        if s == 'alarme':
            x = x[:int(1.1 * SR)] * np.linspace(1, 0.2, int(1.1 * SR))[:, None][:len(x)]
        x *= db(g) / (np.abs(x).max() + 1e-6)
        pico = 0 if s == 'alarme' else int(np.abs(x).max(1).argmax())
        a = int(t * SR) - pico
        x = x[max(0, -a):]
        a = max(0, a)
        x = x[:n - a]
        fx[a:a + len(x)] += x
    # Ducking: 7 dB a menos sob a voz, com entrada de 60 ms e volta de 280 ms.
    env, k = np.zeros(n // 480 + 1), 0.0
    for i in range(len(env)):
        alvo = 1.0 if ativo[i * 480:(i + 8) * 480].any() else 0.0
        k += (alvo - k) * (0.16 if alvo > k else 0.036)
        env[i] = k
    duck = db(-7 * np.interp(np.arange(n), np.arange(len(env)) * 480, env))[:, None].astype(np.float32)
    fim = np.ones((n, 1), np.float32)
    fim[-int(0.25 * SR):, 0] = np.linspace(1, 0.35, int(0.25 * SR))
    res = {'sob a voz: voz - trilha (dB)': round(float(rms(voz[ativo]) - rms((m * duck)[ativo])), 1)}
    DESTINO.mkdir(parents=True, exist_ok=True)
    for suf, mix in (('', voz + m * duck * fim + fx * 0.8), ('-so-legendas', (m * db(6) + fx) * fim)):
        wav, out = SONS / f'{nome}{suf}-mix.wav', DESTINO / f'{nome}{suf}.mp4'
        cru = ['ffmpeg', '-hide_banner', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-af']
        ln = 'alimiter=limit=0.9:attack=3:release=60:level=0,loudnorm=I=-14:TP=-1.5:LRA=9'
        j = json.loads(re.findall(r'\{[^{}]+\}', subprocess.run(cru + [ln + ':print_format=json', '-f', 'null', '-'], input=mix.astype(np.float32).tobytes(), capture_output=True).stderr.decode(errors='replace'))[-1])
        ln += f":measured_I={j['input_i']}:measured_TP={j['input_tp']}:measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true"
        subprocess.run(cru + [ln + ',aresample=192000,alimiter=limit=0.82:level=0,aresample=48000', '-ar', str(SR), str(wav)], input=mix.astype(np.float32).tobytes(), capture_output=True, check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{mudos}/{nome}.mp4', '-i', str(wav), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-maxrate', '20M', '-bufsize', '40M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', str(out)], check=True)
        res[out.name] = medir(out)
    return nome, res


D = json.loads((AQUI / 'sons.json').read_text('utf8'))
with ThreadPoolExecutor(1) as ex:
    for nome, r in ex.map(lambda k: reel(k, D[k], sys.argv[1]), [k for k in D if Path(sys.argv[1], f'{k}.mp4').exists()]):
        print(nome, json.dumps(r, ensure_ascii=False))
