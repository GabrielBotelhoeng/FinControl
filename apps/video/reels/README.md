# Reels v2 do FinControl (9:16, uma dor por vídeo)

Primeiro nicho: **ressaca de segunda**, com 3 ganchos (`a`, `b`, `c`) e o mesmo corpo. Segue o `MANUAL-REELS.md`. Tudo roda
neste computador, sem conta e sem custo. MP3, MP4, WAV e os HTML gerados ficam fora do git.

| Arquivo | O que faz |
|---|---|
| `roteiro.json` | Falas, pausas e o que a legenda mostra |
| `planos.json` | Cortes: clipe, tela do app, recorte destacado, contador |
| `voz_chatterbox.py` | Gera takes de cada fala e escolhe o melhor pela transcrição |
| `voz.py` | Monta a narração e `tempos.json` (`--rascunho` usa edge-tts, só para acertar tempo) |
| `telas.html`, `fotografa.mjs`, `cenas.py` | Conteúdo do monitor, rastreio dos 4 cantos e composição da sala escura |
| `gerar.mjs`, `estilo.css` | Escrevem a composição do HyperFrames e `sons.json` |
| `quadros.mjs` | Folha de quadros sem renderizar |
| `mixar.py` | Ducking, efeitos nos cortes, −14 LUFS, versão narrada e versão só com legendas |

## Refazer (em `apps/video`)

```bash
python reels/voz_chatterbox.py gerar <codigo> <pesos> <referencia.wav> 4 && python reels/voz_chatterbox.py escolher
python reels/voz.py
python reels/cenas.py <pasta com os clipes, nomeados pelo número do Mixkit>
node reels/gerar.mjs
node reels/quadros.mjs ressaca-a.html assets/clipes/loop-ressaca-a.jpg 0 1     # 1o quadro, usado no loop (idem b e c)
HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-a.html --fps 30 -o <mudos>/ressaca-a.mp4
python reels/mixar.py <mudos>
```

## Licenças (conferidas em 2026-12-22)

| Item | Origem | Licença |
|---|---|---|
| Clipes 51602 (monitor), 24839, 8703, 48510, 42133, 8711, 28883, 41638 | `https://assets.mixkit.co/videos/<n>/<n>-1080.mp4` (24839 e 48510 só em 720) | [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree): comercial e anúncios, sem crédito obrigatório |
| Trilha "Thunder" (318) | `https://assets.mixkit.co/music/318/318.mp3` | [Mixkit Stock Music Free](https://mixkit.co/license/#musicFree): redes sociais e anúncios on-line; não vale para TV e rádio |
| Efeitos 166, 1491, 1490, 2299, 1143, 1492, 2358, 2364, 1489, 2356, 948, 1993, 1003 | `https://assets.mixkit.co/active_storage/sfx/<n>/<n>-preview.mp3` | [Mixkit Sound Effects Free](https://mixkit.co/license/#sfxFree): comercial; não redistribuir avulso |
| Voz | [Chatterbox Multilingual pt-br](https://huggingface.co/ResembleAI/Chatterbox-Multilingual-pt-br), local; marca d'água Perth inaudível | MIT |
| Timbre da voz | voz padrão embutida no release do Chatterbox (`conds.pt`), sem clonar ninguém | MIT, a mesma do modelo |
| Outfit, Manrope | Fontsource | SIL OFL 1.1 |
| GSAP, HyperFrames | jsDelivr, npm | Standard "no charge", Apache-2.0 |

As telas do app são capturas da demo. O valor "sobrou do fim de semana" e a bateria do monitor no gancho são ilustração, não tela do app.
