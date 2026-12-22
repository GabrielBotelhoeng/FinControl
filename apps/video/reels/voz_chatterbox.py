"""Takes de narração com o Chatterbox Multilingual pt-br (MIT), na CPU.

Uso, em apps/video:
  python reels/voz_chatterbox.py gerar <pasta do código> <pasta dos pesos> <padrao | referencia.wav> <tentativas> [ids...]
  python reels/voz_chatterbox.py escolher
`gerar` grava assets/audio/reels/takes/<id>-<n>.wav. `escolher` transcreve cada take com o faster-whisper, descarta os que
erram palavra, prefere ritmo de conversa (perto de 15 letras por segundo) e grava escolha.json com o tempo das palavras.
A variável VOZ dá nome à pasta dos takes. Referência só pode ser voz sintética ou gravada com autorização.
"""
import difflib, json, os, re, subprocess, sys, time, unicodedata
from pathlib import Path
import numpy as np

AQUI = Path(__file__).parent
TAKES = AQUI.parent / 'assets' / 'audio' / 'reels' / 'takes' / os.environ.get('VOZ', 'padrao')
SR = 48000


def falas():
    r = json.loads((AQUI / 'roteiro.json').read_text('utf8'))
    for k, v in r.items():
        if k[0] != '_':
            yield from (f for g in v['ganchos'].values() for f in g)
            yield from v['corpo']


def dito(texto):
    return re.sub(r'\{[^|]+\|([^}]+)\}', r'\1', texto)


def gerar(codigo, pesos, referencia, tentativas, ids):
    sys.path.insert(0, f'{codigo}/chatterbox/src')
    import soundfile as sf
    import torch
    torch.set_num_threads(8)
    from chatterbox.tts import ChatterboxTTS
    t = time.time()
    m = ChatterboxTTS.from_local(pesos, 'cpu', t3_filename='t3_pt_br.safetensors', s3gen_filename='s3gen_v3.pt')
    if referencia != 'padrao':  # 'padrao' = voz embutida no release (conds.pt, MIT)
        m.prepare_conditionals(referencia, exaggeration=0.6)
    print(f'modelo em {time.time() - t:.0f}s', flush=True)
    TAKES.mkdir(parents=True, exist_ok=True)
    for n in range(tentativas):
        for f in falas():
            arq = TAKES / f'{f[0]}-{n}.wav'
            if (ids and f[0] not in ids) or arq.exists():
                continue
            torch.manual_seed(100 * n + 7)
            t = time.time()
            w = m.generate(dito(f[1]), exaggeration=[0.6, 0.75, 0.5, 0.7][n % 4], cfg_weight=[0.4, 0.3, 0.5, 0.35][n % 4], temperature=0.8, language_id='pt').squeeze().numpy()
            sf.write(arq, w, m.sr)
            print(f'{arq.name} {len(w) / m.sr:.1f}s de áudio em {time.time() - t:.0f}s', flush=True)


def norma(s):
    return re.sub(r'[^a-z0-9 ]', '', unicodedata.normalize('NFD', s.lower()).encode('ascii', 'ignore').decode())


def tom(x):
    """Variação do tom em semitons (desvio padrão do F0 por autocorrelação): perto de zero soa robótico."""
    y, f0 = x[::6], []
    for i in range(0, len(y) - 400, 160):
        q = y[i:i + 400] - y[i:i + 400].mean()
        if np.sqrt((q ** 2).mean()) < 0.04:
            continue
        ac = np.correlate(q, q, 'full')[399:]
        k = 20 + int(ac[20:107].argmax())
        if ac[k] > 0.5 * ac[0]:
            f0.append(12 * np.log2(8000 / k))
    f0 = np.array(f0)
    return float(f0[np.abs(f0 - np.median(f0)) < 9].std()) if len(f0) > 5 else 0.0


def escolher():
    from faster_whisper import WhisperModel
    w = WhisperModel('small', device='cpu', compute_type='int8', cpu_threads=8)
    escolha = {}
    for f in falas():
        itens = [(m[1] + m[3], m[2].split()) if m[1] else (m[4], [m[4]]) for m in re.finditer(r'\{([^|]+)\|([^}]+)\}(\S*)|(\S+)', f[1])]
        certo = norma(dito(f[1])).replace('567', 'quinhentos e sessenta e sete')
        notas = []
        for arq in sorted(TAKES.glob(f'{f[0]}-?.wav')):
            pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(arq), '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
            x = np.frombuffer(pcm, np.float32).copy()
            x /= np.abs(x).max() + 1e-6
            alto = np.flatnonzero(np.abs(x) > 0.03)
            x = x[max(0, alto[0] - 960):alto[-1] + 2880]
            x[:384] *= np.linspace(0, 1, 384)
            x[-1440:] *= np.linspace(1, 0, 1440)
            s, _ = w.transcribe(x[::3].copy(), language='pt', beam_size=3, word_timestamps=True)
            ps = [p for q in s for p in q.words]
            ouvido = norma(' '.join(p.word.strip() for p in ps)).replace('r 567', '567').replace('567 reais', '567').replace('567', 'quinhentos e sessenta e sete reais')
            igual = difflib.SequenceMatcher(None, certo.replace(' ', ''), ouvido.replace(' ', '')).ratio()
            ritmo = len(certo) / (len(x) / SR)
            nota = igual * 3 - abs(ritmo - 15) / 12 + float(np.mean([p.probability for p in ps] or [0]))
            notas.append((nota, arq, x, ps, igual, ritmo, ouvido))
        if not notas:
            print('SEM TAKE', f[0]); continue
        nota, arq, x, ps, igual, ritmo, ouvido = max(notas, key=lambda n: n[0])
        # Casa as palavras do roteiro com as ouvidas pela posição das letras, para a legenda usar o texto certo.
        alvo = [norma(''.join(fs)).replace(' ', '') for _, fs in itens]
        total, soma = sum(map(len, alvo)), 0
        letras = [(p.start + (p.end - p.start) * i / max(1, len(p.word.strip())), p.start + (p.end - p.start) * (i + 1) / max(1, len(p.word.strip()))) for p in ps for i in range(len(p.word.strip()))]
        palavras = []
        for (leg, _), a in zip(itens, alvo):
            i, j = (int(soma / total * (len(letras) - 1)), int((soma + len(a)) / total * (len(letras) - 1)))
            palavras.append([leg, letras[i][0], letras[j][1]])
            soma += len(a)
        sf_nome = f'ok-{f[0]}.wav'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', str(TAKES / sf_nome)], input=(x * 0.5).tobytes(), check=True)
        escolha[f[0]] = {'arquivo': sf_nome, 'take': arq.name, 'acerto': round(igual, 3), 'letras_por_s': round(ritmo, 1), 'confianca': round(float(np.mean([p.probability for p in ps])), 3), 'tom_st': round(tom(x), 2), 'palavras': [[a, round(b, 3), round(c, 3)] for a, b, c in palavras]}
        print(arq.name, f'acerto={igual:.2f} ritmo={ritmo:.1f} dur={len(x) / SR:.2f}s ({len(notas)} takes) | {ouvido}'.encode('ascii', 'replace').decode())
    v = escolha.values()
    print(f"MEDIA {TAKES.name}: acerto={np.mean([e['acerto'] for e in v]):.3f} ritmo={np.mean([e['letras_por_s'] for e in v]):.1f} confianca={np.mean([e['confianca'] for e in v]):.3f} variacao_tom={np.mean([e['tom_st'] for e in v]):.1f}st falas={len(v)}")
    (TAKES / 'escolha.json').write_text(json.dumps(escolha, ensure_ascii=False, indent=1), 'utf8')


if sys.argv[1] == 'gerar':
    gerar(sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), sys.argv[6:])
else:
    escolher()
