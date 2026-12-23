# Reels v2 do FinControl (9:16, uma dor por vídeo)

Primeiro nicho: **ressaca de segunda**, com 3 ganchos (`a`, `b`, `c`) e o mesmo corpo. Segue o `MANUAL-REELS.md`. Tudo roda
neste computador e sem custo; só a voz do Gemini (Google AI Studio) e os clipes por IA (Google Colab) usam serviço externo, no plano gratuito. MP3, MP4, WAV e os HTML gerados ficam fora do git.

| Arquivo | O que faz |
|---|---|
| `roteiro.json` | Falas, pausas e o que a legenda mostra |
| `planos.json` | Cortes: clipe, tela do app, recorte destacado, contador |
| `voz_chatterbox.py` | Gera takes de cada fala e escolhe o melhor pela transcrição |
| `voz.py` | Monta a narração e `tempos.json` (`--rascunho` usa edge-tts, só para acertar tempo) |
| `voz_nativa.py` | Monta a narração a partir das frases do Gemini (uma por arquivo) e `tempos.json` |
| `telas.html`, `fotografa.mjs`, `cenas.py` | Conteúdo do monitor, rastreio dos 4 cantos e composição da sala escura |
| `gerar.mjs`, `estilo.css` | Escrevem a composição do HyperFrames e `sons.json` |
| `efeitos/` | Biblioteca de efeitos: `efeitos.mjs` (código), `efeitos.css` e `roteiro.json` (qual efeito entra em qual palavra) |
| `heroi.html` | Plano herói 3D (Three.js), renderizado à parte em `assets/clipes/heroi.mp4` |
| `pausa.py` | Abre silêncio entre duas palavras da narração pronta e desloca `tempos.json` |
| `trilha.mjs` | Trilha própria, sintetizada no BPM do reel, com golpes nos cortes de `sons.json` |
| `quadros.mjs` | Folha de quadros sem renderizar |
| `mixar.py` | Voz a −14 LUFS, trilha 14 dB abaixo com ducking de 10 a 12 dB, efeitos nos cortes, final −14 LUFS e −1 dBTP; `--so-legendas` faz também a versão sem voz |

## Refazer (em `apps/video`)

```bash
python reels/voz_chatterbox.py gerar <codigo> <pesos> <referencia.wav> 4 && python reels/voz_chatterbox.py escolher
python reels/voz.py     # ou, com a voz do Gemini: python reels/voz_nativa.py ressaca-a assets/audio/reels/takes/gemini-aoede 1.08
python reels/pausa.py ressaca-a Restaurante, 1.6     # respiro do plano herói; uma vez só depois de voz_nativa.py
python reels/cenas.py <pasta com os clipes: número do Mixkit ou ia-cama, ia-bar, ia-carteira>
cp reels/heroi.html ressaca-heroi.html && HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-heroi.html --quality delivery --fps 30 -o assets/clipes/heroi.mp4
node reels/gerar.mjs && node reels/trilha.mjs ressaca-a
node reels/quadros.mjs ressaca-a.html assets/clipes/loop-ressaca-a.jpg 0 1     # 1o quadro, usado no loop (idem b e c)
HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-a.html --fps 30 -o <mudos>/ressaca-a.mp4
python reels/mixar.py <mudos> [sufixo] [--so-legendas] [--trilha-mixkit]     # a última usa a "Thunder" no lugar da trilha própria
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

## Efeitos (`efeitos/`)

Código próprio, em GSAP, SVG e CSS, sem copiar projeto de terceiros; as ideias vêm de `docs/equipe/video/REFERENCIAS-DESIGN.md`. Cada efeito
se prende a uma palavra de `tempos.json` (`palavra`, `mais`, `ate`), nunca a um segundo fixo, e usa só a timeline, sem relógio nem sorteio solto.

| Efeito | O que faz | Som |
|---|---|---|
| `pix` | Notificações de Pix que caem e empilham (valores ilustrativos) | 2354 |
| `emoji`, `lottie` | Emoji 3D que pula com a palavra; emoji animado | 2358, 2364 |
| `lupa` | Aumenta um ponto da captura real | corte |
| `barra` | Orçamento passa do limite e fica vermelho | 1492 |
| `alerta` | Tremida, bordas vermelhas e faixa; uma vez por reel | 2868 |
| `dividida` | Tela SEM × COM | corte |
| `seta`, `rabisco` (em `planos.json`) | Seta e círculo desenhados à mão | 2376 |
| `chuva` | Emojis caindo pelas laterais, com semente fixa | 1939 |
| contador preso à palavra, botão com dedo e onda | Em `gerar.mjs` | 1992, clique |

Área segura do Instagram: x de 80 a 900, y de 290 a 1450. A legenda ocupa de 1070 a 1250, então nada importante fica ali.

## Plano herói e acabamento de produto

Referência do usuário: comercial de estúdio escuro, com luz de recorte, macro e câmera lenta. Receita, para repetir nos próximos reels:
fundo quase preto; só tiras de luz verde-limão no ambiente (o recorte vem do reflexo no metal); começo em macro no número, órbita lenta e recuo;
foco no alvo (`BokehPass`); varredura de luz no vidro; moedas e poeira devagar; bloom baixo; logo grande ao fundo em tom sobre tom; grão do próprio reel.
A tela é a captura real da demo. A fala e a música respiram 1,6 s nesse plano. O navegador baixa o Three.js do jsDelivr no render.

## Trilha própria e corte na batida (reel A)

139 BPM, escolhido por busca: é o andamento em que as falas aprovadas mais coincidem com a grade de meia batida. Em `planos.json`, `bpm` liga o encaixe:
corte a até 55 ms de uma meia batida vai para ela. A música tem quatro partes: ressaca (menor, com relógio), virada e plano herói (abre e respira),
app (groove, que para no "Estourou") e chamada. O sintetizador é o da skill `motion-reel`, instalada em `~/.claude/skills`; ele não está neste repositório
porque não traz licença. A semente é fixa: a mesma entrada gera sempre a mesma trilha.

## Clipes por IA (ganchos A, B e C)

Imagem-chave no Z-Image Turbo (720x1280, 9 passos, guidance 0, semente 1) e animação no Wan 2.2 I2V 14B Q4_K_M com LoRA Lightx2v (6 passos, 16 quadros/s,
semente 7), no Google Colab gratuito (T4), só por células, com o notebook [wan22_Lightx2v](https://github.com/Isi-dev/Google-Colab_Notebooks/blob/main/wan2_2/wan22_Lightx2v.ipynb).
As pessoas são inventadas pelo modelo. Se perguntarem, dizer que as cenas foram feitas com IA.

Final de todos os prompts de imagem: "Candid documentary photograph, vertical framing, natural skin and material texture, 35mm lens, shallow depth of field, subtle film grain, muted colors, no text, no logos."

| Clipe | Prompt da imagem | Prompt do movimento |
|---|---|---|
| `ia-cama` | Early Monday morning, an ordinary Brazilian man in his late twenties with messy dark hair lies hungover on rumpled white bed sheets, one forearm pressed on his forehead, eyes squinting at the smartphone he holds up in his other hand, back of the phone toward the camera. Cold blue daylight through window blinds, a glass of water and blister pack of pills on the nightstand. | The hungover man lies in bed, slowly rubs his forehead and scrolls the phone with his thumb, then sighs with regret, chest rising. Subtle handheld camera, slow push in. Realistic, natural motion. |
| `ia-bar` | Night at a crowded Brazilian street bar, close view over a wooden table with half empty beer glasses and a bottle in an ice bucket, a hand holds a smartphone with a softly glowing plain green screen above the table toward a small card payment machine, friends blurred in the background, warm red and amber lights. | The hand moves the smartphone closer to the card payment machine and taps it, beer foam settles, friends laugh in the blurred background. Subtle handheld camera. Realistic, natural motion. |
| `ia-carteira` | Two in the morning, close view of two hands holding open a completely empty worn brown leather wallet over a kitchen table with an open paper delivery bag, crumpled burger wrapper and leftover fries, single dim warm lamp, dark background. | The two hands tilt and shake the empty leather wallet, opening it wider to show that nothing is inside. Subtle handheld camera, slow push in. Realistic, natural motion. |
| `ia-beirada` (B) | Early Monday morning, an ordinary Brazilian man in his late twenties with messy dark hair and a wrinkled white t-shirt sits on the edge of an unmade bed, one hand gripping his hair, staring in disbelief at the smartphone he holds low near his knees, back of the phone toward the camera. Medium shot, his head in the upper middle of the frame. Cold blue daylight through window blinds, empty beer bottles on the floor. | Em `colab_clipes.py` |
| `ia-cozinha` (C) | Monday morning in a small Brazilian kitchen, an ordinary Brazilian woman in her late twenties with a messy bun and a wrinkled t-shirt sits at the table, one hand covering her mouth in shock, staring at the smartphone she holds low above the table, back of the phone toward the camera. Medium shot, her head in the upper middle of the frame. Soft window light, a coffee mug and crumpled paper receipts on the table. | Em `colab_clipes.py` |

No T4, o Z-Image precisa de `bfloat16`: em `float16` a imagem sai preta.

## Licenças (conferidas em 2026-12-22)

| Item | Origem | Licença |
|---|---|---|
| Clipe 51602 (monitor) | [página do clipe](https://mixkit.co/free-stock-video/a-young-gamer-in-front-of-a-pc-monitor-with-51602/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipe 8703 (gancho do A) | [página do clipe](https://mixkit.co/free-stock-video/opening-a-beer-bottle-close-up-view-8703/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipe 46885 (balada) | [página do clipe](https://mixkit.co/free-stock-video/a-boy-and-a-girl-dancing-together-at-a-party-46885/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipe 26090 (delivery) | [página do clipe](https://mixkit.co/free-stock-video/table-in-a-living-room-with-fast-food-while-a-26090/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipe 41638 (gancho do C) | [página do clipe](https://mixkit.co/free-stock-video/programmer-using-his-cell-phone-while-working-at-his-desk-41638/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipe 41241 (jantar, para o "agradar") | [página do clipe](https://mixkit.co/free-stock-video/couple-clinking-her-wine-glasses-during-a-romantic-dinner-41241/) | "Free" na página do clipe: [Mixkit Stock Video Free](https://mixkit.co/license/#videoFree), vale para comercial e anúncios on-line, sem crédito obrigatório |
| Clipes 24839 e 48510 (até a v4): **não usar** | Mixkit | Mixkit Restricted License: só uso pessoal. Trocados na v5 por 8703 e 46885 |
| Clipe 42133 (até a v4): **não usar** | Mixkit | Licença livre, mas a tela mostra a Amazon, marca de terceiros. Trocado na v5 pelo 26090 |
| Clipes 8711 e 28883 (só em versões antigas) | Mixkit | "Free" na página do clipe |
| Trilha do reel A | `trilha.mjs`, sintetizada por código, sem samples | Própria |
| Trilha "Thunder" (318), ganchos B e C e versão alternativa do A | `https://assets.mixkit.co/music/318/318.mp3` | [Mixkit Stock Music Free](https://mixkit.co/license/#musicFree): redes sociais e anúncios on-line; não vale para TV e rádio |
| Efeitos 166, 1491, 1490, 2299, 1143, 1492, 2358, 2364, 1489, 2356, 948, 1993, 1003, 2354, 1992, 2868, 2376, 1939 | `https://assets.mixkit.co/active_storage/sfx/<n>/<n>-preview.mp3` | [Mixkit Sound Effects Free](https://mixkit.co/license/#sfxFree): comercial; não redistribuir avulso |
| Voz (reel A atual) | Gemini TTS, voz Aoede (seção acima) | Gemini API Additional Terms |
| Voz (versões anteriores) | [Chatterbox Multilingual pt-br](https://huggingface.co/ResembleAI/Chatterbox-Multilingual-pt-br), local; marca d'água Perth inaudível | MIT |
| Timbre da voz | voz padrão embutida no release do Chatterbox (`conds.pt`), sem clonar ninguém | MIT, a mesma do modelo |
| Outfit, Manrope | Fontsource | SIL OFL 1.1 |
| GSAP, HyperFrames | jsDelivr, npm | Standard "no charge", Apache-2.0 |
| Three.js 0.180, lottie-web 5.13 | jsDelivr | MIT |
| Emojis 3D (`assets/emoji/*.png`) | [Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji) | MIT |
| Emojis animados (`assets/emoji/noto-*.json`) | [Google Noto Animated Emoji](https://googlefonts.github.io/noto-emoji-animation/) | CC BY 4.0: **pôr na legenda do post** "Emojis animados: Google Noto Emoji, CC BY 4.0" |
| Imagens-chave | [Z-Image Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo) | Apache-2.0 |
| Animação | [Wan 2.2 I2V A14B](https://huggingface.co/Wan-AI/Wan2.2-I2V-A14B), [LoRA Lightx2v](https://huggingface.co/lightx2v/Wan2.1-I2V-14B-480P-StepDistill-CfgDistill-Lightx2v) | Apache-2.0. A cópia quantizada usada (`Isi99999/Wan2.2BasedModels`) não declara licença própria; vale a do modelo de origem |
| Ferramentas no Colab | ComfyUI (fork Isi-dev), Practical-RIFE | GPL-3.0 e MIT; não entram no vídeo. O repositório do notebook não declara licença, por isso não foi copiado para cá |

As telas do app são capturas da demo. Os valores dos selos dos ganchos ("sobrou do fim de semana", "a conta, hoje") são ilustração, não tela do app.
