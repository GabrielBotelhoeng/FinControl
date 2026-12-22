# Progresso dos reels v2 (SP27) — reel "ressaca" (2026-12-22)

Regras: `docs/equipe/video/MANUAL-REELS.md` (no checkout principal, C:/Users/botel/OneDrive/Desktop/FinControl). Sem preços, só demo, nada pago, sem push.
Detalhes e licenças: `reels/README.md`. Atalhos usados abaixo:
- `S` = C:/Users/botel/AppData/Local/Temp/claude/s/956548005700/scratchpad (temporário: pode sumir)
- `V` = esta pasta (apps/video). Rodar tudo a partir dela, no Git Bash.

## Estado
- [x] Roteiro (`reels/roteiro.json`) e planos (`reels/planos.json`): corpo único + ganchos a, b, c.
  - a: "Sexta: só uma cerveja. Segunda: cadê meu dinheiro?" (POV: segunda, 7h da manhã)
  - b: "Acordou de ressaca... e a conta acordou pior?" (POV: a ressaca bateu no bolso)
  - c: "Quanto você gastou no fim de semana? Pois é. Nem você sabe." (POV: abriu o app do banco na segunda)
- [x] Composição, legendas, celular 3D, contadores e loop (`reels/gerar.mjs`, `reels/estilo.css`), conferidos em quadros no gancho a. Ganchos b e c: quadros gerados, ainda NÃO olhados.
- [x] Cenas em `assets/clipes/` (fora do git). Originais do Mixkit em `docs/equipe/video/v2/fontes/<n>.mp4`.
- [x] Efeitos e trilha 318 em `assets/audio/reels/`. Efeito de moeda: 1993.
- [x] Voz: reel A com Gemini TTS (ver o fim deste arquivo); a do Chatterbox foi reprovada.
- [ ] Regerar cenas com os tempos finais, renderizar, mixar (`reels/mixar.py` nunca foi executado), medir, conferir, commit, reportar.
- [ ] Depois do aval do usuário: nichos "endividado para agradar" e "salário que some".

## Voz
Proibido: amostra pt_br_f2.wav (já apagada, com os takes dela). Só voz sintética. Escolher entre:
1. `padrao`: voz embutida do Chatterbox (conds.pt, MIT). Rodando em segundo plano, 3 takes por frase, em `assets/audio/reels/takes/padrao/<id>-<n>.wav`; o melhor de cada vai para `ok-<id>.wav` + `escolha.json`.
2. `qwen`: voz criada no Qwen3-TTS VoiceDesign (Apache-2.0) e usada como referência no Chatterbox. Instalando em `S/qw`, pesos em `S/qwen`. Ainda não gerada.
As métricas não detectam sotaque: na dúvida, entregar as duas versões do reel. Registrar a escolha em `reels/README.md` (a linha "Voz de referência" ainda cita a f2: corrigir).

```bash
# ambientes: S/cb (chatterbox, transformers 4.46.3), S/voz (edge-tts, opencv), S/qw (qwen-tts)
# código do TTS: S/space (do Space oficial ResembleAI/Chatterbox-Multilingual-TTS-pt-br); pesos: S/modelo
VOZ=padrao $S/cb/Scripts/python reels/voz_chatterbox.py gerar $S/space $S/modelo padrao 3   # pula os que já existem
VOZ=padrao python reels/voz_chatterbox.py escolher      # Python do sistema (faster-whisper)
# Qwen: Qwen3TTSModel.from_pretrained('S/qwen', device_map='cpu', dtype=torch.bfloat16).generate_voice_design(text=~10 s em pt, language='Portuguese',
#   instruct='mulher brasileira, 25-30 anos, tom de conversa, levemente irônica, energia de reels') -> assets/audio/reels/ref-qwen.wav
VOZ=qwen $S/cb/Scripts/python reels/voz_chatterbox.py gerar $S/space $S/modelo assets/audio/reels/ref-qwen.wav 3
VOZ=qwen python reels/voz_chatterbox.py escolher
```
Velocidade: modelo carrega em 35 s; cerca de 7,7 tokens/s (25 tokens = 1 s de fala). RAM apertada (16 GB): não rodar Qwen e Chatterbox juntos.

## Placas e cantos
Monitor: Mixkit 51602 (tela verde). `reels/cenas.py` acha os 4 cantos por quadro (HSV, casco convexo), suaviza com polinômio de grau 4 e aplica a homografia (igual a matrix3d) + brilho, reflexo e tinta. Não há cantos digitados à mão. Trechos: ss 0,4 espelhado/roxo (saldo, bateria) e ss 5,4 limão (app-relatorios).

## Montar e renderizar (depois da voz)
```bash
VOZ=<padrao|qwen> $S/voz/Scripts/python reels/voz.py
$S/voz/Scripts/python reels/cenas.py ../../docs/equipe/video/v2/fontes     # uns 100 s; aceita rótulos (ex.: mon-saldo) para refazer só alguns
node reels/gerar.mjs
for g in a b c; do node reels/quadros.mjs ressaca-$g.html assets/clipes/loop-ressaca-$g.jpg 0 1; done   # 1o quadro para o loop (hoje são imagens pretas provisórias)
export HYPERFRAMES_NO_TELEMETRY=1
npx hyperframes@0.10.62 render -c ressaca-a.html --quality delivery --fps 30 -o $S/mudos/ressaca-a.mp4   # idem b e c; ainda não testado com estes HTML
$S/voz/Scripts/python reels/mixar.py $S/mudos     # saída em docs/equipe/video/v2/ + métricas
```
Conferir no fim: quadros do MP4, cortes, LUFS -14, pico <= -1 dBTP, voz x trilha, transcrição da mixagem.
Commit: só `apps/video` (sem MP3, MP4 e HTML gerado), mensagem em português, sem push. Relatar com `maestri ask "Orquestrador"`.

## Atualização
- Voz `padrao`: 15 falas avaliadas, acerto 0,973, ritmo 15,5, confiança 0,842, tom 3,2 st. A marca saiu errada ("se encontrou"): o roteiro agora fala "Fin Control"; `virada` e `delivery` sendo refeitas com 6 takes.
- Qwen instalado (`reels/voz_qwen.py`) -> `assets/audio/reels/ref-qwen.wav`; depois takes com VOZ=qwen.

## Obrigatório na v2 (CodeRabbit PR #54, 2026-12-22)
1. capturar.mjs:168: gravar as capturas numa pasta temporária e trocar só no fim, para uma falha no meio não misturar WebPs novos com capturas.json antigo.
2. narrar.py:27-28: procurar o modelo só em tts/ e exigir exatamente 1 .onnx e 1 voices.
3. quadros.mjs:30: conferir o erro e o status de saída do ffmpeg.
4. quadros.mjs:30: usar uma pasta própria por rodada (ou nb_frames = files.length), para quadros antigos não entrarem na folha nova.
- Voz `padrao` COMPLETA (acerto 0,985, confiança 0,855, marca certa). Qwen: ref-qwen.wav pronta; takes interrompidos por falta de RAM (retomar sozinho, com o mesmo comando). Reel sendo montado com VOZ=padrao.
- Render e mixagem do gancho a TESTADOS e ok (24,4 s; -14 LUFS). Correções feitas (cartão 3D cortado, bitrate, pico). Re-renderizando a, b, c (`--workers 3`), log em S/render.log; depois `reels/mixar.py S/mudos`. README já corrigido (voz padrão, MIT).
- PRONTOS em docs/equipe/video/v2/: ressaca-{a,b,c}.mp4 e ressaca-{a,b,c}-so-legendas.mp4 (conferidos). Falta: aval do usuário (ouvir a voz: sotaque não é mensurável), versão com voz qwen se pedirem, outros 2 nichos.

## Reel A com voz do Gemini (2026-12-22, noite)
- Usuário achou a voz do Chatterbox baixa e "portunhol" e escolheu o Gemini TTS. Voz Aoede, 8 frases em `assets/audio/reels/takes/gemini-aoede/` (fora do git), montadas por `reels/voz_nativa.py` a 1.08. Detalhes e termos no `reels/README.md`.
- Mixagem nova em `reels/mixar.py`: voz -14,1 LUFS, trilha -28,0 sob a fala (14,1 dB de diferença), ducking 11,1 dB, final -14,0 LUFS e -1,6 dBTP.
- PRONTO: `docs/equipe/video/v2/ressaca-a-gemini.mp4` (26,5 s) e `ressaca-a-gemini-previa.mp4` (720p, 4,6 MB).
- `tempos.json` e `sons.json` agora só têm o reel A com esta voz. Ganchos b e c: gerar no AI Studio só a frase do gancho (gb1+gb2, gc1+gc2), mesma voz e estilo, e repetir voz_nativa, cenas, gerar, render e mixar.
- Falta: aval do usuário sobre a voz (sotaque não é mensurável).

## Em andamento: clipes por IA e efeitos no reel A (2026-12-22, noite; voz Aoede e mixagem APROVADAS)
1. Colab (Chrome, `Untitled1.ipynb`, drive/1Us7PacIwC9TJmCmSM5yfJvPJD-iczH_y, T4): célula 1 gera imagens-chave Z-Image Turbo em `/content/chaves/{cama,bar,carteira}-{1,2}.png`. Depois: reiniciar a sessão, rodar as células 1 e 3 do `wan22_Lightx2v.ipynb` do Isi-dev (já lido, sem token; não montar o Drive antes de rodar código de terceiros), 49 quadros, 480x854 no teste e 720x1280 no final.
2. `reels/planos.json` JÁ aponta para `ia-cama` (ga2), `ia-bar` (bar) e `ia-carteira` (delivery+1.05): salvar os clipes como `docs/equipe/video/v2/fontes/ia-<nome>.mp4`; sem eles o reel A não monta.
3. Efeitos em `reels/efeitos/`, presos às palavras do `tempos.json`, conforme `docs/equipe/video/REFERENCIAS-DESIGN.md` (checkout principal): 1 a 2 por segundo, até 3 juntos, 8 a 12 emojis, área y 300 a 1450 e x 80 a 900. Fluent 3D (MIT) e Noto Lottie (CC BY 4.0).
4. Corrigir os 4 itens do CodeRabbit listados acima (nenhum feito ainda).
5. Montar: gerar.mjs, cenas.py (S/voz), render `hyperframes@0.10.62 --workers 3`, `mixar.py <mudos> -gemini`, prévia 720p crf 26; conferir transcrição, LUFS e quadros; README com prompts e licenças; commit sem push; avisar o Orquestrador.
