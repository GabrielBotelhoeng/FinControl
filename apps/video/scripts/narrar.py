"""Versão narrada do vídeo 16:9, com voz local e grátis (Kokoro-82M, Apache-2.0).

Lê as falas de roteiro.js, sintetiza cada uma no seu instante e mistura com o som do vídeo pronto, baixando a trilha
enquanto a voz fala. A imagem não é renderizada de novo.
Uso, em apps/video: python scripts/narrar.py <video.mp4> <saida.mp4> [voz, padrão pf_dora]
Requer: pip install kokoro-onnx soundfile, e o modelo que `hyperframes tts` baixa em ~/.cache/hyperframes.
"""
import glob
import json
import os
import re
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

video, saida = sys.argv[1:3]
voz = sys.argv[3] if len(sys.argv) > 3 else "pf_dora"
aqui = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(aqui, "..", "roteiro.js"), encoding="utf-8") as f:
    falas = json.loads(re.search(r"window\.ROTEIRO = (\[.*\]);", f.read(), re.S).group(1))

cache = os.path.expanduser("~/.cache/hyperframes/tts")


def unico(padrao):
    """O único arquivo que casa com o padrão dentro de tts/; com zero ou vários, para em vez de adivinhar."""
    achados = [a for a in glob.glob(f"{cache}/**/{padrao}", recursive=True) if os.path.isfile(a)]
    if len(achados) != 1:
        raise SystemExit(f"Esperava 1 arquivo {padrao} em {cache}, achei {len(achados)}: {achados}")
    return achados[0]


modelo, vozes = unico("*.onnx"), unico("*voices*")
kokoro = Kokoro(modelo, vozes)

taxa = 24000
pista = np.zeros(taxa * 68, dtype=np.float32)
for i, fala in enumerate(falas):
    audio, taxa_voz = kokoro.create(fala["fala"], voice=voz, speed=1.05, lang="pt-br")
    assert taxa_voz == taxa
    inicio = int(fala["inicio"] * taxa)
    limite = int((falas[i + 1]["inicio"] if i + 1 < len(falas) else 68) * taxa)
    if inicio + len(audio) > limite:
        raise SystemExit(f"A fala {i + 1} passa do início da próxima: encurte o texto ou aumente o intervalo.")
    pista[inicio : inicio + len(audio)] += audio

with tempfile.TemporaryDirectory() as pasta:
    wav = os.path.join(pasta, "voz.wav")
    sf.write(wav, pista, taxa)
    filtro = (
        "[1:a]aresample=48000,loudnorm=I=-16:TP=-2,aresample=48000,asplit=2[v][chave];"
        "[0:a]volume=-5dB[som];[som][chave]sidechaincompress=threshold=0.02:ratio=6:attack=30:release=400[baixo];"
        "[baixo][v]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.84:level=false[a]"
    )
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", video, "-i", wav, "-filter_complex", filtro, "-map", "0:v", "-map", "[a]",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", saida],
        check=True,
    )
print("pronto:", saida)
