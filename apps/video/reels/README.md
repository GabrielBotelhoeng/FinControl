# Reels v2 do FinControl (9:16, uma dor por vídeo)

Primeiro nicho: **ressaca de segunda**, com 3 ganchos (`a`, `b`, `c`) e o mesmo corpo. Segue o `MANUAL-REELS.md`. Tudo roda
neste computador e sem custo; só a voz do Gemini é gerada no Google AI Studio (uso gratuito). MP3, MP4, WAV e os HTML gerados ficam fora do git.

| Arquivo | O que faz |
|---|---|
| `roteiro.json` | Falas, pausas e o que a legenda mostra |
| `planos.json` | Cortes: clipe, tela do app, recorte destacado, contador |
| `voz_chatterbox.py` | Gera takes de cada fala e escolhe o melhor pela transcrição |
| `voz.py` | Monta a narração e `tempos.json` (`--rascunho` usa edge-tts, só para acertar tempo) |
| `voz_nativa.py` | Monta a narração a partir das frases do Gemini (uma por arquivo) e `tempos.json` |
| `telas.html`, `fotografa.mjs`, `cenas.py` | Conteúdo do monitor, rastreio dos 4 cantos e composição da sala escura |
| `gerar.mjs`, `estilo.css` | Escrevem a composição do HyperFrames e `sons.json` |
| `quadros.mjs` | Folha de quadros sem renderizar |
| `mixar.py` | Voz a −14 LUFS, trilha 14 dB abaixo com ducking de 10 a 12 dB, efeitos nos cortes, final −14 LUFS e −1 dBTP; `--so-legendas` faz também a versão sem voz |

## Refazer (em `apps/video`)

```bash
python reels/voz_chatterbox.py gerar <codigo> <pesos> <referencia.wav> 4 && python reels/voz_chatterbox.py escolher
python reels/voz.py     # ou, com a voz do Gemini: python reels/voz_nativa.py ressaca-a assets/audio/reels/takes/gemini-aoede 1.08
python reels/cenas.py <pasta com os clipes, nomeados pelo número do Mixkit>
node reels/gerar.mjs
node reels/quadros.mjs ressaca-a.html assets/clipes/loop-ressaca-a.jpg 0 1     # 1o quadro, usado no loop (idem b e c)
HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-a.html --fps 30 -o <mudos>/ressaca-a.mp4
python reels/mixar.py <mudos> [sufixo] [--so-legendas]
```

## Voz do Gemini (reel A, 2026-12-22)

- Modelo `gemini-3.8-flash-tts`, no [Google AI Studio](https://aistudio.google.com/generate-speech), sem chave de API e sem custo.
- Voz pré-definida **Aoede** ("Breezy, Middle pitch"). Testadas também Laomedeia e Leda; a Aoede teve a maior confiança na transcrição
  (0,908) e a menor semelhança com espanhol. Isso não mede sotaque: quem decide é o ouvido.
- Estilo, igual em todas as frases: "fale em português do Brasil, sotaque paulista neutro, tom de conversa de reels, animada e levemente irônica".
- Uma geração por frase, baixada em WAV como `takes/gemini-aoede/<ordem>-<falas>.wav` (fora do git), acelerada 8% na montagem.
- As vozes do catálogo marcadas como "Portuguese" pedem chave paga; por isso não foram usadas.

Termos lidos em 2026-12-22: [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms) (vigência 23/03/2026) e
[Generative AI Prohibited Use Policy](https://policies.google.com/terms/generative-ai/use-policy) (17/12/2024).

- O Google não reivindica a propriedade do que é gerado; a responsabilidade pelo uso é de quem publica.
- O serviço é para uso profissional ou empresarial. **Não há cláusula que proíba o uso comercial da saída, nem uma que o autorize de forma
  expressa**, no gratuito ou no pago. Não foram lidos os Google APIs Terms of Service nem a prévia da política que muda em 05/01/2027.
- No uso gratuito, o Google pode usar textos e áudios para melhorar produtos, com revisão humana: não enviar dado pessoal nem segredo.
- É proibido enganar dizendo que o conteúdo foi feito só por humanos ou imitar uma pessoa real. Se perguntarem, dizer que a voz é sintética.

## Licenças (conferidas em 2026-12-22)

| Item | Origem | Licença |
|---|---|---|
| Clipes 51602 (monitor), 24839, 8703, 48510, 42133, 8711, 28883, 41638 | `https://assets.mixkit.co/videos/<n>/<n>-1080.mp4` (24839 e 48510 só em 720) | [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree): comercial e anúncios, sem crédito obrigatório |
| Trilha "Thunder" (318) | `https://assets.mixkit.co/music/318/318.mp3` | [Mixkit Stock Music Free](https://mixkit.co/license/#musicFree): redes sociais e anúncios on-line; não vale para TV e rádio |
| Efeitos 166, 1491, 1490, 2299, 1143, 1492, 2358, 2364, 1489, 2356, 948, 1993, 1003 | `https://assets.mixkit.co/active_storage/sfx/<n>/<n>-preview.mp3` | [Mixkit Sound Effects Free](https://mixkit.co/license/#sfxFree): comercial; não redistribuir avulso |
| Voz (reel A atual) | Gemini TTS, voz Aoede (seção acima) | Gemini API Additional Terms |
| Voz (versões anteriores) | [Chatterbox Multilingual pt-br](https://huggingface.co/ResembleAI/Chatterbox-Multilingual-pt-br), local; marca d'água Perth inaudível | MIT |
| Timbre da voz | voz padrão embutida no release do Chatterbox (`conds.pt`), sem clonar ninguém | MIT, a mesma do modelo |
| Outfit, Manrope | Fontsource | SIL OFL 1.1 |
| GSAP, HyperFrames | jsDelivr, npm | Standard "no charge", Apache-2.0 |

As telas do app são capturas da demo. O valor "sobrou do fim de semana" e a bateria do monitor no gancho são ilustração, não tela do app.
