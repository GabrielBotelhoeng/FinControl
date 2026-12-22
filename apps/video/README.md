# Vídeo de apresentação do FinControl (sub-projeto 27)

HTML + GSAP renderizado em MP4 no próprio computador pelo HyperFrames. Nada pago, sem login e sem nuvem.

| Peça | Fonte | Saída (fora do git) |
|---|---|---|
| 16:9, 1920x1080, 68 s | `index.html` | `docs/equipe/video/fincontrol-apresentacao-16x9.mp4` |
| 9:16, 1080x1920, 29 s | `vertical.html` | `docs/equipe/video/fincontrol-vertical-9x16.mp4` |
| 16:9 com narração (alternativa) | `scripts/narrar.py` | `docs/equipe/video/fincontrol-apresentacao-16x9-narrado.mp4` |

`roteiro.js` guarda as legendas e as falas do 16:9; as legendas do vertical ficam em `vertical.html`.

## Refazer

Em `apps/video`, com Node 22+, ffmpeg e `HYPERFRAMES_NO_TELEMETRY=1`:

```bash
node scripts/capturar.mjs                                    # telas reais, pela demo pública
node scripts/quadros.mjs index.html <pasta> 5,13.5,24        # confere quadros sem renderizar
npx hyperframes@0.10.62 render --quality delivery --fps 30 -o ../../docs/equipe/video/fincontrol-apresentacao-16x9.mp4
npx hyperframes@0.10.62 render -c vertical.html --quality delivery --fps 30 -o ../../docs/equipe/video/fincontrol-vertical-9x16.mp4
```

O lint do HyperFrames acusa `multiple_root_compositions` porque as duas peças dividem a pasta; cada render usa só a sua.

## Áudios (fora do git)

O repositório é público e os efeitos do Pixabay não podem ser redistribuídos avulsos, então **nenhum MP3 vai para o
git**. As composições leem os arquivos em `assets/audio/` (ignorada). Neste computador há uma cópia em
`docs/equipe/video/audio/`: basta copiar os 7 arquivos para `assets/audio/`. Sem ela, em `apps/video`, no Git Bash:

```bash
mkdir -p assets/audio
# Efeitos: Pixabay, pelo repositório do HyperFrames
for f in pop click-soft whoosh-short key-press impact-bass-1; do
  curl -fL -o assets/audio/$f.mp3 https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/$f.mp3
done
# Música: baixa a original e gera os dois cortes (abafada até a revelação, aberta depois)
curl -fL -o /tmp/Inspired.mp3 https://incompetech.com/music/royalty-free/mp3-royaltyfree/Inspired.mp3
trilha() { # saída, duração, instante da revelação, início e duração do fade final
  ffmpeg -y -ss 0.475 -t $2 -i /tmp/Inspired.mp3 -filter_complex "[0]volume=-4.5dB,asplit=2[a][b];[a]lowpass=f=420,volume=-2dB,afade=t=out:st=$3.7:d=0.3[a1];[b]afade=t=in:st=$3.8:d=0.2[b1];[a1][b1]amix=2:normalize=0,afade=t=out:st=$4:d=$5[o]" -map "[o]" -ar 48000 -b:a 192k assets/audio/$1
}
trilha trilha-16x9.mp3 68 9 65.6 2.4
trilha trilha-9x16.mp3 29 2 27 2
```

| Arquivo | De onde baixar | Licença |
|---|---|---|
| `trilha-16x9.mp3`, `trilha-9x16.mp3` | ["Inspired", Kevin MacLeod](https://incompetech.com/music/royalty-free/mp3-royaltyfree/Inspired.mp3) | [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/), crédito obrigatório |
| `pop.mp3` | [skill `media-use` do HyperFrames](https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/pop.mp3), origem [Pixabay](https://pixabay.com/sound-effects/) | [Pixabay Content License](https://pixabay.com/service/license-summary/) |
| `click-soft.mp3` | [skill `media-use` do HyperFrames](https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/click-soft.mp3), origem [Pixabay](https://pixabay.com/sound-effects/) | [Pixabay Content License](https://pixabay.com/service/license-summary/) |
| `whoosh-short.mp3` | [skill `media-use` do HyperFrames](https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/whoosh-short.mp3), origem [Pixabay](https://pixabay.com/sound-effects/) | [Pixabay Content License](https://pixabay.com/service/license-summary/) |
| `key-press.mp3` | [skill `media-use` do HyperFrames](https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/key-press.mp3), origem [Pixabay](https://pixabay.com/sound-effects/) | [Pixabay Content License](https://pixabay.com/service/license-summary/) |
| `impact-bass-1.mp3` | [skill `media-use` do HyperFrames](https://raw.githubusercontent.com/heygen-com/hyperframes/main/skills/media-use/audio/assets/sfx/impact-bass-1.mp3), origem [Pixabay](https://pixabay.com/sound-effects/) | [Pixabay Content License](https://pixabay.com/service/license-summary/) |

## O que é real

Telas e recortes são capturas da demo, com dados de exemplo. A faixa "Modo demo" foi escondida. O cartão do saldo e os
cartões dos planos foram refeitos em HTML com os valores da demo e de `PLAN_PRICES_CENTS`. **Se um preço ou a regra do
teste grátis mudar, o vídeo precisa ser refeito.**

## Licenças

| Item | Origem | Licença |
|---|---|---|
| Música "Inspired" | Kevin MacLeod, incompetech.com | CC BY 4.0: **crédito obrigatório**, já na cartela final; repetir na descrição ao publicar. Alterações: cortada, volume ajustado e abafada no começo |
| Efeitos (`pop`, `click-soft`, `whoosh-short`, `key-press`, `impact-bass-1`) | Pixabay, pela skill `media-use` | Pixabay Content License: sem crédito obrigatório, mas sem redistribuir os arquivos avulsos |
| Outfit e Manrope | Fontsource, as mesmas do site | SIL OFL 1.1 |
| GSAP 3.15.1 | jsDelivr | Standard "no charge" |
| HyperFrames | npm | Apache-2.0 |
| Voz `pf_dora` (só na versão narrada) | Kokoro-82M, local | Apache-2.0 |

Crédito para colar: `Música: "Inspired", Kevin MacLeod (incompetech.com). Licença Creative Commons: By Attribution 4.0, http://creativecommons.org/licenses/by/4.0/`
