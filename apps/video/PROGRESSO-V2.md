# Progresso dos reels v2 (SP27) — reel "ressaca" (2026-12-22)

Regras: `docs/equipe/video/MANUAL-REELS.md` (no checkout principal, C:/Users/botel/OneDrive/Desktop/FinControl). Sem preços, só demo, nada pago, sem push.
Detalhes e licenças: `reels/README.md`. Atalhos usados abaixo:
- `S` = C:/Users/botel/AppData/Local/Temp/claude/s/956548005700/scratchpad (temporário: pode sumir)
- `V` = esta pasta (apps/video). Rodar tudo a partir dela, no Git Bash.

## PAUSADO (23/12, decisão do usuário): LER PRIMEIRO, vale sobre tudo o que está abaixo
- `agradar-b` e `salario-b` ficam para depois; os três da ressaca (v5) bastam por enquanto. NÃO tentar o Colab nem retomar sem novo aviso do Orquestrador.
- As VOZES dos dois estão prontas (Aoede, 7 falas cada), em `V/assets/audio/reels/takes/`. Estão fora do git: só existem neste computador, não apagar.
  - `gemini-aoede-agradar-b/`: já montada em `assets/audio/reels/agradar-b-voz.wav` (22,8 s). Falta `pausa.py agradar-b Fatura 1.6`.
  - `gemini-aoede-salario-b/`: as 2 últimas falas (`5-vencer.wav`, `6-alimentacao.wav`) saíram em 23/12 e foram conferidas pela transcrição. Falta montar: `voz_nativa.py salario-b <pasta> 1.08`.
- Se retomar, falta: clipes `pago` e `aperto` (agradar) e `vazio` e `moedas` (salário) na GPU do Colab, recusada por limite de uso até 23/12, 9h10; uma cena livre de presente; planos, efeitos, render e mixagem. A célula 0 do `Untitled1.ipynb` está salva e pronta para rodar. Passos em "Nichos: onde parei".
- O navegador da extensão é o Brave do usuário: antes de usar, ver se o mouse está parado, e usar só abas novas.

## v5 (22/12, 23h10): entregas atuais
- Item URGENTE resolvido: A, B e C refeitos em `docs/equipe/video/v2/`: `ressaca-a-v5-thunder.mp4`, `ressaca-b-v5.mp4`, `ressaca-c-v5.mp4`, cada um com `-leve.mp4` (1080p, menos de 25 MB) e `-previa.mp4` (720p).
- Trocas: 24839 -> 8703, 48510 -> 46885 e 42133 -> 26090 (o 42133 é livre, mas mostrava a Amazon). NÃO publicar v4 nem versões anteriores.
- Licença: na página do clipe, o campo `copyrightNotice` diz "Free" ou "Mixkit Restricted License". Abrir uma página por vez no navegador: pedidos em lote acionam a verificação do Cloudflare.
- `gerar.mjs` e `cenas.py` agora pulam reels sem planos (`agradar-b` não atrapalha mais).
- Render: `--workers 2`, dois reels ao mesmo tempo, cerca de 2 min (sobram 2 GB de memória; não rodar três).
- PRÓXIMO: nada por enquanto (ver "PAUSADO").

## PONTO DE RETOMADA (22/12, 22h40): LER PRIMEIRO, vale sobre tudo o que está abaixo
- PRONTOS e conferidos, em `docs/equipe/video/v2/` (cada um com `-previa.mp4`): `ressaca-a-v4-thunder.mp4` (28,1 s), `ressaca-b-v4.mp4` (27,1 s) e `ressaca-c-v4.mp4` (28,2 s). Os `-v3` ficaram como estavam.
- Correções feitas no corpo comum: `fixo` no `conta` (o selo já entra em 25%) e `legendas` no plano herói (a legenda fica no vão acima do cartão verde e acompanha a câmera). O A tinha os mesmos dois problemas.
- Medidas dos três: -14,0 LUFS, pico até -1,5 dBTP, voz 14,1 dB acima da trilha.
- Orquestrador conferiu os três e mandou as prévias ao usuário. Contadores: deixar subindo (decidido). O PR só do código sai pelo DevOps depois do #53.
- AGORA: APROVADOS os roteiros de `reels/ROTEIROS-NICHOS.md`. Fazer primeiro o gancho B de cada nicho (`agradar-b` e `salario-b`), corpos como estão, Thunder, voz Aoede; A e C depois. Entregar final e prévia abaixo de 25 MB, sem push.

### AO VOLTAR (22/12, contexto limpo a pedido do Orquestrador): ordem dos passos
1. Trocar os clipes 24839 e 48510 e refazer A, B e C como -v5 (seção URGENTE; não depende de cota). Ordem proposta ao Orquestrador, ainda sem resposta: conferir se ele mandou outra.
2. `agradar-b`, depois `salario-b` (seção "Nichos: onde parei").
- O Colab NÃO está gerando nada: a GPU gratuita foi recusada por limite de uso e nenhuma imagem nem clipe saiu. A aba do `Untitled1.ipynb` ficou aberta; mandei salvar com Ctrl+S, mas não confirmei: conferir se a célula 0 tem `pago`, `aperto`, `vazio` e `moedas`.
- Render: cerca de 3,5 min por reel, um de cada vez, 1 processo, em primeiro plano. Mixagem dos três pode ser em paralelo. O A usa `--trilha-mixkit` (Thunder).

### URGENTE: licença de dois clipes dos reels já entregues (22/12)
- 24839 (brinde, gancho do A) e 48510 (balada, corpo de A, B e C) são "Mixkit Restricted License: personal use only". NÃO publicar A, B e C v4 (nem versões antigas) antes da troca.
- Trocar os dois por clipes com "Free License" na página do próprio clipe, em `planos.json`; rodar `cenas.py`, `gerar.mjs`, loop do A, render e `mixar.py` com sufixo -v5. Conferidos como livres: 51602, 41638, 42133, 41241. Ainda sem conferir: 8703, 8711, 28883 (versões antigas).

### Nichos: onde parei (22/12, fim da noite)
- Cotas gratuitas esgotadas hoje: GPU do Colab (nenhum clipe novo) e voz do AI Studio (parou depois de 10 falas). Não pagar nem trocar de conta: esperar renovar.
- `agradar-b`: voz COMPLETA e montada (`takes/gemini-aoede-agradar-b`, 22,8 s, em `tempos.json`). Falta `pausa.py agradar-b Fatura 1.6`.
- `salario-b`: voz COMPLETA desde 23/12 em `takes/gemini-aoede-salario-b`; falta montar.
- Colab: a célula 0 do `Untitled1.ipynb` já baixa o modelo, gera as imagens `pago`, `aperto`, `vazio` e `moedas` (sementes 1 e 2) e prepara o Wan. Rodar, olhar a folha, pôr as sementes em ESCOLHA e rodar `reels/colab_clipes.py`. pago e aperto = gb1 e gb2 do agradar; vazio e moedas = gb1 e gb2 do salario.
- Mixkit: conferir a licença na página de CADA clipe. "Restricted License" não serve (14839, 8994 e 45727 descartados). 41241 (jantar) é livre e está em `fontes/`. Falta uma cena livre de presente.
- ATENÇÃO: enquanto `planos.json` não tiver `agradar`, `gerar.mjs` e `cenas.py` falham, porque `tempos.json` já tem `agradar-b`.
- Próximo: planos e efeitos do `agradar` (telas em `ROTEIROS-NICHOS.md`), quadros, clipes do Colab, render com 1 processo, `mixar.py <mudos> -v1`, prévia, conferir e reportar.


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

## Em andamento: ganchos B e C com o acabamento do A (pedido de 2026-12-22)

**Decidido:** reel A v3 aprovado pelo usuário com a trilha THUNDER; o final é `docs/equipe/video/v2/ressaca-a-v3-thunder.mp4`.
**Pedido:** B e C com o mesmo acabamento (clipes por IA onde fizer sentido, efeitos presos às palavras, plano herói, −14 LUFS, voz 14 dB acima, Thunder).
Entregar um por vez, final e prévia abaixo de 25 MB, e mandar os caminhos com `maestri ask "Orquestrador"`. Sem push; depois dos dois, o DevOps faz o PR só do código.

**Plano dos ganchos** (corpo de `planos.json` é comum aos três, então clipes do corpo, herói e contador já valem)
- B, "Acordou de ressaca... / e a conta acordou pior?": gb1 = `ia-cama` (já existe; usar `zoom` 1.2 e `chipTopo` 488), gb2 = clipe novo `ia-beirada`.
- C, "Quanto você gastou no fim de semana? / Pois é. Nem você sabe.": gc1 = clipe novo `ia-cozinha`; gc2 = `ia-cozinha` em outro trecho ou o 41638 atual.
- `efeitos/roteiro.json` só tem `ressaca-a`: copiar as entradas do corpo para `ressaca-b` e `ressaca-c` e criar as do gancho.
- B e C não têm `bpm` (ele liga a trilha própria e o encaixe na batida). Sem `bpm`, `mixar.py` já usa a Thunder.

**Estado das ferramentas ao parar**
- Colab, aba 174832122 (T4): célula em execução gera `beirada-1/2` e `cozinha-1/2` em `/content/chaves` (Z-Image) e depois prepara o Wan. Nenhuma imagem vista ainda.
  Quando aparecer "PREPARO OK": escolher as sementes na folha, colar `reels/colab_clipes.py` (`colab.global.notebook.cells[0].setText(...)`, Ctrl+F9). Cerca de 22 min por clipe.
  O Colab cai por inatividade depois de terminar: baixar logo. O download vira `.tmp` em `~/Downloads`, mas é o zip completo. A célula de preparo fica salva no `Untitled1.ipynb`.
- AI Studio, aba 174832128 (`/generate-speech`): voz Aoede e estilo já preenchidos. A 1ª tentativa deu "Failed to generate content: permission denied"; nenhuma fala nova saiu.
  O texto ficou com um "a" sobrando no começo ("aAcordou"): apagar tudo e redigitar. Se o erro continuar, avisar o Orquestrador; não usar chave paga.
- Falas que faltam: "Acordou de ressaca... e a conta acordou pior?" e "Quanto você gastou no fim de semana? Pois é. Nem você sabe."

**Passos por gancho (exemplo B)**
1. Montar `assets/audio/reels/takes/gemini-aoede-b/` com `1-gb1+gb2.wav` e cópias de `2-` a `8-` de `gemini-aoede/`; rodar `python reels/voz_nativa.py ressaca-b assets/audio/reels/takes/gemini-aoede-b 1.08`
   (conferir se `ressaca-a` continua em `tempos.json`) e `python reels/pausa.py ressaca-b Restaurante, 1.6`.
2. `node reels/gerar.mjs`; `$PY reels/cenas.py ../../docs/equipe/video/v2/fontes <rótulos novos>`; `node reels/quadros.mjs ressaca-b.html assets/clipes/loop-ressaca-b.jpg 0 1`; folha de quadros.
3. `HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-b.html --quality delivery --fps 30 --workers 4 -o <mudos>/ressaca-b.mp4`; `$PY reels/mixar.py <mudos> -v3`.
4. Prévia: `ffmpeg -i X.mp4 -vf scale=720:-2:flags=lanczos -c:v libx264 -crf 25 -pix_fmt yuv420p -c:a copy -movflags +faststart X-previa.mp4` (recomprimir o áudio estoura o pico).
5. Conferir no MP4: quadros, −14 LUFS, transcrição (passar o áudio como numpy ao faster-whisper; abrir o MP4 direto dá erro do PyAV). README, commit, reportar.

- `$PY` = `C:/Users/botel/AppData/Local/Temp/claude/s/956548005700/scratchpad/voz/Scripts/python`. `<mudos>`: pasta no scratchpad da sessão com só o reel da vez.
- Clipes de origem (fora do git): `docs/equipe/video/v2/fontes/ia-*.mp4`. Plano herói pronto em `assets/clipes/heroi.mp4`.

### Ponto de retomada das 22h20 (já cumprido)
**Feito**
- Gancho B v3 entregue ao usuário (o Orquestrador mandou a prévia), antes das correções abaixo: `docs/equipe/video/v2/ressaca-b-v3.mp4` (27,1 s) e `-previa.mp4` (5,7 MB); -14,0 LUFS, -1,6 dBTP, voz 14,1 dB acima da trilha. Commit 794d6e2, sem push.
- Gancho C montado, ainda NÃO renderizado: `ia-cozinha.mp4` em `fontes/`, cena `via-cozinha-1`, `ressaca-c.html` e `loop-ressaca-c.jpg` gerados. Os quadros do gancho foram vistos e estão bons.
- Colab: as duas células terminaram e os dois clipes já foram baixados. Não falta nada lá; a sessão T4 pode ser encerrada. AI Studio: nada pendente.

**Correções pedidas pelo Orquestrador (fazer ANTES de renderizar o C; ainda não começadas)**
- (1) Perto dos 20 s, o selo mostra "18% sobrou no mês" e o cartão mostra 25%. O valor em `planos.json` já é 25: o 18% é o contador subindo de 0 a 25 (`conta()` em `gerar.mjs`, 0,7 s).
  Corrigir para o selo já entrar em 25% (ex.: opção `fixo` no `conta` do plano `sobrou`, sem contagem). Avaliar o mesmo nos outros contadores que têm o valor real no cartão ao lado (534, 567, 126%).
- (2) Perto dos 7 s (a partir de "O FinControl"), a legenda cai sobre "Patrimônio" no plano herói. Subir ou descer a legenda, ou escurecer o fundo atrás dela, só durante esse plano (de `ini[heroi]` até o plano seguinte), na área segura (y de 290 a 1450).
- O reel A usa o mesmo corpo e o mesmo `gerar.mjs`, então deve ter os dois problemas: conferir nos quadros do A.
- Depois: `gerar.mjs`, folha de quadros desses trechos nos três, render do C e novo render do B (e do A, se confirmado, com `--trilha-mixkit` para manter a Thunder). Não sobrescrever o A aprovado: usar outro sufixo e avisar.

**Próximo passo (gancho C, já com as correções), em `apps/video`**
1. Render em primeiro plano, com 1 processo (cerca de 4 min; em segundo plano foi encerrado por falta de memória):
   `mkdir -p $O/mudos-c; HYPERFRAMES_NO_TELEMETRY=1 npx hyperframes@0.10.62 render -c ressaca-c.html --quality delivery --fps 30 --workers 1 -o $O/mudos-c/ressaca-c.mp4`
2. `export O PY D; bash $O/entrega.sh c`: mixa com a Thunder, faz a prévia, mede, transcreve e gera a folha `$O/final-c.jpg` (olhar).
   `O`=C:/Users/botel/AppData/Local/Temp/claude/s/851001574581/scratchpad, `PY`=C:/Users/botel/AppData/Local/Temp/claude/s/956548005700/scratchpad/voz/Scripts/python, `D`=../../docs/equipe/video/v2
   Se o `entrega.sh` tiver sumido, usar os passos 3 a 5 de "Passos por gancho".
3. Atualizar este arquivo, commit local e `maestri ask "Orquestrador"` com os caminhos, a duração e as medidas; lembrar o crédito "Emojis animados: Google Noto Emoji, CC BY 4.0". Sem push: depois dos dois, o DevOps faz o PR só do código.
4. Fechar as abas do Colab e do AI Studio abertas por mim.

### Atualização das 21h20 (vale sobre o "estado ao parar" acima)
- FEITO: falas do Gemini de B e C (`takes/gemini-aoede-b` e `-c`), `voz_nativa` + `pausa` (B 26,4 s, C 27,5 s; `voz_nativa.py` agora preserva os outros reels), `planos.json` e `efeitos/roteiro.json` dos dois, cena `v41638-12`.
- Colab: `Untitled1.ipynb` (reabrir por colab.research.google.com > Recentes), painel Terminal disponível. Z-Image em `float16` dá imagem PRETA no T4: usar `bfloat16`. O download pelo cliente do Hugging Face trava: baixar com `curl -C -` em `/content/zimg`.
- `beirada-1` aprovada. Depois de "PREPARO OK": rodar `reels/colab_clipes.py` com as sementes em ESCOLHA; baixar; pôr `ia-beirada.mp4` e `ia-cozinha.mp4` em `fontes/`.
- GANCHO B ENTREGUE (22h15): `docs/equipe/video/v2/ressaca-b-v3.mp4` e `-previa.mp4`. Falta só o C: baixar `ia-cozinha.mp4` pelo painel Arquivos do Colab (clipes/ > botão direito > Fazer download; o automático não dispara).
- Render com `--workers 1`, em primeiro plano (cerca de 4 min): em segundo plano foi encerrado por falta de memória.
- Depois, por gancho: `cenas.py ... via-beirada-8` (B) ou `via-cozinha-1` (C), `gerar.mjs`, loop, render, `mixar.py`, prévia, conferir, reportar.

## Reel A v3 entregue (2026-12-22)

- `docs/equipe/video/v2/ressaca-a-v3.mp4` (28,07 s, 1080x1920) e `ressaca-a-v3-previa.mp4` (6 MB): três clipes por IA, efeitos, plano herói e trilha própria a 139 BPM.
- `ressaca-a-v3-thunder*.mp4`: o mesmo vídeo com a trilha "Thunder", já aprovada antes. O usuário escolheu esta como final.
- Os 4 itens do CodeRabbit estão corrigidos. Prévia: copiar o áudio (`-c:a copy`); recomprimir estourou o pico.
- Clipes de IA em `docs/equipe/video/v2/fontes/ia-*.mp4`, fora do git: sem eles o reel A não monta.
- Post: a legenda precisa do crédito "Emojis animados: Google Noto Emoji, CC BY 4.0".

