"""Mixa os reels com a voz na frente: voz a -14 LUFS, trilha cerca de 14 dB abaixo dela, efeitos nos cortes, final a -14 LUFS e -1 dBTP.

A trilha abaixa de 10 a 12 dB enquanto há fala (sidechaincompress do ffmpeg) e é alinhada para o "drop" cair na virada (a revelação do app).
Saída: docs/equipe/video/v2/<reel><sufixo>.mp4 e, com --so-legendas, também <reel><sufixo>-so-legendas.mp4.
Uso: python reels/mixar.py <pasta dos vídeos mudos> [sufixo] [--so-legendas]
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
import numpy as np

AQUI = Path(__file__).parent
SONS = AQUI.parent / 'assets' / 'audio' / 'reels'
DESTINO = AQUI.parents[2] / 'docs' / 'equipe' / 'video' / 'v2'
SR = 48000
# nome: ([arquivos em rodízio], ganho dB, começa no pico?) ; o pico do efeito cai no corte
FX = {'corte': (['s166', 's1491', 's1490'], -13), 'grave': (['s2299'], -9), 'impacto': (['s1143'], -5), 'subida': (['s1492'], -11), 'pop': (['s2358', 's2364'], -16),
      'cartao': (['s1489'], -17), 'clique': (['s2356'], -14), 'erro': (['s948'], -17), 'moeda': (['s1993'], -15), 'alarme': (['s1003'], -17),
      'plim': (['s2354'], -12), 'caixa': (['s1992'], -14), 'alerta': (['s2868'], -15), 'risco': (['s2376'], -15), 'chuva': (['s1939'], -16)}

# Voz: tira o grave e o abafado, dá presença e comprime em dois estágios, para as sílabas fracas não sumirem no celular.
VOZ = ('highpass=f=80,equalizer=f=200:t=q:w=1:g=-2,equalizer=f=4000:t=q:w=1:g=3,acompressor=threshold=-24dB:ratio=3:attack=5:release=80,'
       'acompressor=threshold=-16dB:ratio=2:attack=20:release=200')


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


def filtrar(af, *entradas):
    """Passa os áudios (n, 2) por um filtro do ffmpeg; com duas entradas, `af` é um filter_complex que termina em [o]."""
    with tempfile.TemporaryDirectory() as pasta:
        cmd = ['ffmpeg', '-hide_banner', '-v', 'error']
        for i, x in enumerate(entradas):
            Path(pasta, f'{i}.f32').write_bytes(x.astype(np.float32).tobytes())
            cmd += ['-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', str(Path(pasta, f'{i}.f32'))]
        cmd += ['-filter_complex', af, '-map', '[o]'] if len(entradas) > 1 else ['-af', af]
        y = np.frombuffer(subprocess.run(cmd + ['-ar', str(SR), '-ac', '2', '-f', 'f32le', '-'], capture_output=True, check=True).stdout, np.float32).reshape(-1, 2)
    n = len(entradas[0])
    return np.pad(y, ((0, max(0, n - len(y))), (0, 0)))[:n].copy()


def lufs(x):
    s = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-af', 'ebur128', '-f', 'null', '-'], input=x.astype(np.float32).tobytes(), capture_output=True).stderr.decode(errors='replace')
    return float(re.findall(r'I:\s+(-?[\d.]+) LUFS', s)[-1])


def nivelar(x, alvo, teto):
    """Leva a `alvo` LUFS segurando os picos em `teto` (limitador a 192 kHz, para valer o pico real)."""
    g = alvo - lufs(x)
    for _ in range(4):
        y = filtrar(f'volume={g}dB,aresample=192000,alimiter=limit={db(teto)}:attack=2:release=60:level=0:latency=1,aresample={SR}', x)
        falta = alvo - lufs(y)
        if abs(falta) < 0.1:
            break
        g += falta
    return y, g


def reel(nome, d, mudos, sufixo, so_legendas):
    n = int(d['duracao'] * SR)
    voz = np.zeros((n, 2), np.float32)
    v = ler(SONS / f'{nome}-voz.wav')[:n]
    voz[:len(v)] = v
    voz, _ = nivelar(filtrar(VOZ, voz), -14, -2)
    # Onde há fala: envelope de 10 ms, sem contar pausas maiores que 0,15 s.
    h = SR // 100
    e = np.sqrt((voz[:n // h * h, 0].reshape(-1, h) ** 2).mean(1)) > 0.02
    e = np.convolve(e, np.ones(15), 'same') > 0
    ativo = np.zeros(n, bool)
    ativo[:len(e) * h] = np.repeat(e, h)

    if d.get('bpm') and '--trilha-mixkit' not in sys.argv:
        # Trilha própria (reels/trilha.mjs): já nasce com os golpes nos cortes, sem alinhar.
        m = ler(SONS / f'trilha-{nome}.wav')
        m = np.pad(m, ((0, n), (0, 0)))[:n]
    else:
        m = ler(SONS / f"m{d['trilha']}.mp3")
        ini = int((drop(m) - d['virada']) * SR)
        m = np.pad(m, ((max(0, -ini), n), (0, 0)))[max(0, ini):][:n]
    v0 = int(d['virada'] * SR)
    # O drop abre 2 dB acima da introdução.
    m[:v0] *= db(-22 - rms(m[:v0]))
    m[v0:] *= db(-20 - rms(m[v0:]))
    # Ducking: a razão é ajustada até a trilha cair 11 dB, em média, enquanto há fala.
    razao = 2.0
    for _ in range(6):
        baixa = filtrar(f'[0][1]sidechaincompress=threshold=0.02:ratio={razao}:attack=15:release=450:knee=3:detection=rms[o]', m, voz)
        queda = float(rms(m[ativo]) - rms(baixa[ativo]))
        if abs(queda - 11) < 0.3:
            break
        razao = float(np.clip(razao * (11 / queda) ** 1.3, 1.1, 20))
    baixa *= db(lufs(voz[ativo]) - 14.1 - lufs(baixa[ativo]))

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
    # Os efeitos também cedem um pouco sob a fala, para não cobrir sílaba.
    fx_voz = filtrar('[0][1]sidechaincompress=threshold=0.05:ratio=1.5:attack=5:release=150[o]', fx, voz) * db(-3)
    fim = np.ones((n, 1), np.float32)
    fim[-int(0.25 * SR):, 0] = np.linspace(1, 0.35, int(0.25 * SR))

    res = {}
    versoes = [(sufixo, voz + baixa * fim + fx_voz)]
    if so_legendas:
        versoes.append((f'{sufixo}-so-legendas', (m * db(6) + fx) * fim))
    DESTINO.mkdir(parents=True, exist_ok=True)
    for i, (suf, mix) in enumerate(versoes):
        y, g = nivelar(mix, -14, -1.6)
        wav, out = SONS / f'{nome}{suf}-mix.wav', DESTINO / f'{nome}{suf}.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', str(wav)], input=y.tobytes(), check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{mudos}/{nome}.mp4', '-i', str(wav), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-maxrate', '20M', '-bufsize', '40M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', str(out)], check=True)
        res[out.name] = medir(out)
        if i == 0:
            v, t = lufs(voz[ativo]) + g, lufs(baixa[ativo]) + g
            res['na mixagem'] = {'voz sozinha (LUFS)': round(lufs(voz) + g, 1), 'trilha sob a fala (LUFS)': round(t, 1), 'voz - trilha (dB)': round(v - t, 1),
                                 'voz - (trilha + efeitos) (dB)': round(v - lufs((baixa + fx_voz)[ativo]) - g, 1), 'ducking médio (dB)': round(queda, 1), 'razão': round(razao, 2)}
    return res


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    for nome, d in json.loads((AQUI / 'sons.json').read_text('utf8')).items():
        if Path(args[0], f'{nome}.mp4').exists():
            print(nome, json.dumps(reel(nome, d, args[0], args[1] if len(args) > 1 else '', '--so-legendas' in sys.argv), ensure_ascii=False, indent=1))
