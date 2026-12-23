"""Prepara as cenas de vídeo dos reels: cortes verticais do Mixkit e o monitor com a tela trocada.

Monitor: acha os 4 cantos da tela verde em cada quadro, suaviza a trajetória e aplica a mesma transformação de um matrix3d
(homografia) levando o conteúdo direto para 1080x1920, com brilho em modo screen, reflexo e tinta da luz da sala.
Os clipes (24 qps) rodam a 30 qps, 25% mais rápidos, para não repetir quadro.
Uso, em apps/video: python reels/cenas.py <pasta dos clipes> [rótulo ...]   (precisa de opencv-python-headless e numpy)
"""
import json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import cv2
import numpy as np

AQUI = Path(__file__).parent
SAIDA = AQUI.parent / 'assets' / 'clipes'
L, A, FPS, TW, TH = 1080, 1920, 30, 1720, 760
MONITOR = '51602'
TOM = {'frio': (1.12, 1.0, 0.86), 'roxo': (1.35, 0.72, 1.12), 'limao': (0.8, 1.08, 0.95), 'quente': (0.75, 0.9, 1.22)}  # BGR


def planos():
    """Lista (reel-gancho, índice, plano, início, duração), com o corte 2 quadros antes da fala."""
    P, T = (json.loads((AQUI / f).read_text('utf8')) for f in ('planos.json', 'tempos.json'))
    for nome, t in T.items():
        reel, g = nome.rsplit('-', 1)
        if g not in P.get(reel, {}).get('ganchos', {}):  # voz pronta, mas ainda sem planos
            continue
        ps = P[reel]['ganchos'][g]['planos'] + P[reel]['corpo']
        ini = [0.0 if i == 0 else round((t['falas'][p['de']] + p.get('mais', 0) - 0.066) * FPS) / FPS for i, p in enumerate(ps)]
        fim = round((t['fala'] + 0.75) * FPS) / FPS
        for i, p in enumerate(ps):
            yield nome, i, p, ini[i], (ini[i + 1] if i + 1 < len(ps) else fim) - ini[i]


def rotulo(p):
    return f"mon-{p['tela']}" if p['tipo'] == 'monitor' else f"v{p['src']}-{int(p['ss'] * 10)}"


def escritor(nome):
    return subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{L}x{A}', '-r', str(FPS), '-i', '-',
                             '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-g', '15', '-pix_fmt', 'yuv420p', '-threads', '4', str(SAIDA / f'{nome}.mp4')], stdin=subprocess.PIPE)


def corte(p, dur, pasta):
    """Corte vertical: recorta em volta do foco, escurece, puxa a sombra para o frio e segura o branco."""
    f = p.get('foco', 0.5)
    vf = (f"setpts=PTS-STARTPTS,fps={FPS},scale=-2:{A}:flags=lanczos,crop={L}:{A}:(iw-{L})*{f}:0,"
          "eq=contrast=1.12:brightness=-0.06:saturation=1.12,colorbalance=rs=-0.06:bs=0.08:gs=0.02:rh=0.03,curves=all='0/0 0.5/0.42 1/0.9',unsharp=5:5:0.6")
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(p['ss']), '-t', str(dur + 0.4), '-i', f"{pasta}/{p['src']}.mp4", '-an', '-vf', vf,
                    '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-g', '15', '-pix_fmt', 'yuv420p', '-threads', '4', str(SAIDA / f'{rotulo(p)}.mp4')], check=True)


def cantos(quadro):
    hsv = cv2.cvtColor(quadro, cv2.COLOR_BGR2HSV)
    m = cv2.morphologyEx(cv2.inRange(hsv, (50, 150, 70), (75, 255, 255)), cv2.MORPH_CLOSE, np.ones((25, 25)))
    c = max(cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0], key=cv2.contourArea)
    q = cv2.approxPolyDP(cv2.convexHull(c), 0.02 * cv2.arcLength(c, True), True).reshape(-1, 2).astype(np.float32)
    if len(q) != 4:
        return None
    s, d = q.sum(1), q[:, 0] - q[:, 1]
    return np.array([q[s.argmin()], q[d.argmax()], q[s.argmax()], q[d.argmin()]])  # TL, TR, BR, BL


def monitor(p, dur, pasta):
    n = int(round((dur + 0.2) * FPS))
    cap = cv2.VideoCapture(f'{pasta}/{MONITOR}.mp4')
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(p['ss'] * 24))
    quadros = [q for ok, q in (cap.read() for _ in range(n)) if ok]
    n = len(quadros)
    if p.get('flip'):
        quadros = [cv2.flip(q, 1) for q in quadros]
    brutos = [cantos(q) for q in quadros]
    ks = [i for i, c in enumerate(brutos) if c is not None]
    x = np.arange(n) / max(1, n - 1)
    ajuste = np.zeros((n, 4, 2), np.float32)
    for a in range(4):
        for b in range(2):
            ajuste[:, a, b] = np.polyval(np.polyfit(x[ks], [brutos[k][a, b] for k in ks], 4), x)
    telas = subprocess.run(['node', str(AQUI / 'fotografa.mjs'), p['tela'], str(n)], capture_output=True, check=True).stdout
    tam = TW * TH * 3
    base = np.array([[0, 0], [TW, 0], [TW, TH], [0, TH]], np.float32)
    tom = np.array(TOM[p['tom']], np.float32)
    yy = np.arange(A, dtype=np.float32)[:, None, None]
    out = escritor(rotulo(p))
    fim = int(round(dur * FPS))
    for i, q in enumerate(quadros):
        c = ajuste[i]
        tela = np.frombuffer(telas[i * tam:(i + 1) * tam], np.uint8).reshape(TH, TW, 3)[:, :, ::-1]
        # Câmera: aproxima devagar e, nos últimos 7 quadros, entra na tela (zoom-through).
        larg = np.linalg.norm(c[1] - c[0])
        e = np.clip((i - (fim - 7)) / 7, 0, 1.2)
        z = 1010 / larg * (1 + 0.06 * i / n) * (1 + 3.2 * e ** 2.4)
        cx, cy = c.mean(0)
        M = np.array([[z, 0, 540 - z * cx], [0, z, 770 + 190 * min(1, e) - z * cy], [0, 0, 1]], np.float32)
        # Tira o verde que a tela jogava na sala e pinta com a luz do nicho.
        f = q.astype(np.float32)
        f[:, :, 1] = np.minimum(f[:, :, 1], np.maximum(f[:, :, 0], f[:, :, 2]) * 1.06 + 3)
        topo = cv2.GaussianBlur(cv2.warpPerspective(f, M, (L, A), borderMode=cv2.BORDER_REFLECT), (0, 0), 34)
        sala = cv2.warpPerspective(f, M, (L, A), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)
        y0, y1 = M[1, 2], M[1, 2] + z * 1080
        dentro = np.clip((yy - y0) / 130, 0, 1) * np.clip((y1 - yy) / 170, 0, 1)
        queda = 1 - 0.75 * np.clip(np.maximum(y0 - yy, yy - y1) / 420, 0, 1)
        sala = (sala * dentro + topo * (1 - dentro) * 0.8) * queda * tom * 1.18
        # Tela: cantos exatos, com 3 px de folga para cobrir a borda verde.
        centro = c.mean(0)
        alvo = c + (c - centro) / np.linalg.norm(c - centro, axis=1, keepdims=True) * 3.5
        H = M @ cv2.getPerspectiveTransform(base, alvo.astype(np.float32))
        img = cv2.warpPerspective(tela, H, (L, A), flags=cv2.INTER_AREA if z < 1.6 else cv2.INTER_LINEAR).astype(np.float32)
        msk = cv2.GaussianBlur(cv2.warpPerspective(np.full((TH, TW), 255, np.uint8), H, (L, A)), (0, 0), 0.9).astype(np.float32)[:, :, None] / 255
        # Brilho da tela na sala (duas larguras) e reflexo na mesa.
        peq = cv2.resize(img, (L // 6, A // 6), interpolation=cv2.INTER_AREA)
        luz = cv2.resize(cv2.GaussianBlur(peq, (0, 0), 7) * 0.45 + cv2.GaussianBlur(peq, (0, 0), 34) * 0.75, (L, A))
        fundo = sala + luz * (0.12 + sala / 255 * 2.2)
        base_y = (H @ np.array([TW / 2, TH, 1]))
        base_y = base_y[1] / base_y[2]
        ref = cv2.GaussianBlur(cv2.warpAffine(img, np.array([[1, 0, 0], [0, -0.7, base_y * 1.7 + 50]], np.float32), (L, A)), (0, 0), 24)
        fundo += ref * 0.2 * np.clip(1 - (yy - base_y) / 420, 0, 1) * (yy > base_y)
        # Vidro: reflexo diagonal bem fraco por cima do conteúdo.
        img = img * 0.94 + luz * 0.06 + 7
        final = fundo * (1 - msk) + img * msk
        if e > 0:  # borrão de movimento do mergulho
            k = 1 + 0.05 * float(min(1, e))
            for _ in range(3):
                final = (final + cv2.warpAffine(final, np.array([[k, 0, 540 * (1 - k)], [0, k, 960 * (1 - k)]], np.float32), (L, A))) / 2
        out.stdin.write(np.clip(final, 0, 255).astype(np.uint8).tobytes())
    out.stdin.close()
    out.wait()


def main():
    pasta, so = sys.argv[1], sys.argv[2:]
    SAIDA.mkdir(parents=True, exist_ok=True)
    maior = {}
    for _, _, p, _, dur in planos():
        if p['tipo'] in ('monitor', 'video'):
            r = rotulo(p)
            maior[r] = (p, max(dur, maior.get(r, (p, 0))[1]))
    trabalho = [(r, v) for r, v in maior.items() if not so or r in so]
    with ThreadPoolExecutor(2) as ex:
        fs = [(r, ex.submit(monitor if p['tipo'] == 'monitor' else corte, p, d, pasta)) for r, (p, d) in trabalho]
        for r, f in fs:
            f.result()
            print('pronto', r)


if __name__ == '__main__':
    main()
