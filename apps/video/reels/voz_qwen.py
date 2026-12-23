"""Cria uma voz sintética por descrição no Qwen3-TTS VoiceDesign (Apache-2.0), para servir de referência ao Chatterbox.

Não imita nenhuma pessoa. Uso: python reels/voz_qwen.py <pasta dos pesos>  ->  assets/audio/reels/ref-qwen.wav
"""
import sys, time
from pathlib import Path
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

torch.set_num_threads(8)
torch.manual_seed(11)
t = time.time()
m = Qwen3TTSModel.from_pretrained(sys.argv[1], device_map='cpu', dtype=torch.bfloat16)
print(f'modelo em {time.time() - t:.0f}s', flush=True)
w, sr = m.generate_voice_design(
    text='Cara, deixa eu te contar uma coisa. Eu saí na sexta, juro que era só uma cerveja, e na segunda eu olhei a conta e pensei: gente, cadê o meu dinheiro?',
    language='Portuguese',
    instruct='Mulher brasileira de 25 a 30 anos, sotaque brasileiro neutro, tom de conversa com uma amiga, levemente irônica, animada, ritmo rápido de vídeo curto, voz natural e próxima do microfone.',
)
sf.write(Path(__file__).parent.parent / 'assets/audio/reels/ref-qwen.wav', w[0], sr)
print(f'{len(w[0]) / sr:.1f}s de áudio em {time.time() - t:.0f}s')
