# Sub-projeto 21: faixas iguais em X e molduras realistas — design e plano

_2026-11-25 · Frontend (tarefa T-008 do Orquestrador) · branch `feat/site-faixas-e-molduras` · base `main` f595ea3. Continua o sub-projeto 20 (adicionais visuais; substitui as decisões V5, sobre o estilo da faixa de trás, e V8, sobre a moldura do iPad) e respeita o 18 (HTML estático, PageSpeed). Sem API, sem banco, sem migration._

## 1. Pedido do usuário (captura do celular, 2026-11-25)

1. **Manter** os objetos flutuando (ele gostou).
2. **Faixas:** hoje a de trás tem outro modelo (verde-folha, texto claro, letra menor). As **duas** devem ficar no **mesmo modelo da limão**: fundo `#C8F24B`, texto escuro com a mesma fonte, peso e tamanho, e as mesmas bolinhas separadoras, cruzando em X (inclinações opostas, sentidos opostos). A de trás se diferencia no máximo por uma sombra leve.
3. **Molduras:** os celulares e o iPad ficaram "muito feios, muito arredondados". Os celulares devem parecer um **iPhone 17 Pro Max** de verdade, e o iPad um **iPad Pro** no mesmo nível. Tudo em código (CSS), sem imagem de IA nem 3D, em todas as molduras de celular do site (herói, recursos, seção do MacBook) e no `TabletFrame`.

Diagnóstico das molduras: o raio era fixo em px (`rounded-[44px]` no celular grande, `rounded-[22px]` no pequeno e no iPad), então a mesma moldura ficava redonda demais quando encolhia (22 px em ~105 px de largura é 21%; no iPad, 22 px em ~145 px é 15%, quando o real fica em ~6%). Faltavam o metal da borda, os botões e a ilha em cápsula de verdade; o celular parecia um bloco preto.

## 2. Medidas de referência

| Aparelho | Medida pública | No CSS (frações da largura do aparelho, `cqw`) |
|---|---|---|
| iPhone 17 Pro Max | corpo 78,0 × 163,4 mm; tela 6,9" de 1320 × 2868 px (~73,3 mm de largura) | borda total de cada lado (78 − 73,3) / 2 ≈ 2,35 mm ≈ **3 cqw**: metal 0,8 cqw + vidro preto 2,2 cqw |
| | Dynamic Island 126 × 37 pt a 11 pt do topo, numa tela de 440 pt | largura **28,6%** da tela, proporção 126/37, a 2,5% da largura do topo |
| | canto da tela ≈ 55 pt em 440 pt (12,5%), canto contínuo da Apple | raio CSS a ~80% do nominal (o canto circular do CSS parece mais redondo que o contínuo): tela **9,5 cqw**, corpo **12,5 cqw** (concêntrico: 9,5 + 3) |
| | botões: Ação e volume à esquerda; lateral e Controle da Câmera à direita | ressaltos de 0,7 cqw nas alturas do aparelho (Ação 18–22%, volume 26–32% e 35–41%, lateral 27–38%, câmera 58–66%) |
| iPad Pro 11" (M4) | corpo 177,5 × 249,7 mm; tela 1668 × 2420 px (~160,5 × 233 mm) | borda de cada lado ≈ 8,5 mm ≈ **4,8 cqw**, igual nos quatro lados: metal 0,7 + vidro preto 4,1 |
| | canto da tela 18 pt em 834 pt (2,2%) | tela **1,7 cqw**, corpo **6,5 cqw** (concêntrico); câmera no centro da borda de cima; botão de cima e volume à direita |

As medidas usam **container queries** (`container-type: inline-size` na raiz da moldura e unidades `cqw` dentro dela): a mesma moldura fica proporcional de ~105 px (seção do MacBook) a ~330 px (recursos), sem pontos de quebra.

## 3. Decisões (F1–F3, M1–M6)

| # | Decisão | Motivo |
|---|---|---|
| F1 | As duas faixas usam **o mesmo estilo**: `bg-brand` (`#C8F24B`), `text-brand-fg`, `font-display font-semibold`, `text-lg md:text-3xl`, `px-4 md:px-7`, `py-4 md:py-5`, bolinhas `h-2.5 w-2.5 bg-brand-fg md:h-3 md:w-3`. O `Track` deixa de ter variação visual; `back` só troca o sentido (`site-marquee-track-back`). Os termos de cada faixa continuam os seus. | Pedido 2. Contraste do texto: ~14:1. |
| F2 | A de trás tem só uma **sombra leve**; a da frente mantém a `shadow-bar`. Onde se cruzam, a sombra da frente separa as duas. | "no máximo com uma sombra leve, sem mudar cor nem fonte". |
| F3 | A geometria do SP20 fica (computador: 3° e −2°, cruzando no meio; celular: encontram-se na ponta esquerda e se afastam), com ajuste de posição no celular se a faixa de trás, agora mais alta, precisar para continuar com 2 termos inteiros à vista a 360 e 390 px. Pontas em degradê, cópia `aria-hidden`, leitura única, parada com movimento reduzido e com o mouse: sem mudança. | Legibilidade (QA, SP20). |
| M1 | `PhoneFrame` com cara de iPhone 17 Pro Max: corpo com **moldura de metal** (gradiente de cinzas de titânio com um brilho diagonal e um fio de luz interno), **vidro preto** fino e uniforme, a tela com o raio concêntrico e a **Dynamic Island** em cápsula (preta, com a lente da câmera sugerida). | Pedido 3. |
| M2 | **Botões laterais** em CSS (`aria-hidden`), saindo 0,7 cqw do corpo, com o mesmo metal. | Pedido 3. |
| M3 | **Proporção da tela:** a captura é de uma janela de 390 × 844 (sem barra de status) e já tem a proporção da tela real (0,462 contra 0,460). Uma faixa de status mínima (5% da largura, cor do fundo do app) fica em cima para a ilha não cobrir o logo do app: a tela fica 1,9% mais alta que a real. **Desvio consciente**; recortar a captura cortaria o logo ou a barra de baixo. | Fidelidade sem perder o conteúdo. |
| M4 | `TabletFrame` com cara de iPad Pro: bordas finas iguais (4,8 cqw), metal fino, raio concêntrico pequeno, câmera na borda de cima e os botões. | Pedido 3. |
| M5 | Os tamanhos `sm`/`md` do `PhoneFrame` deixam de existir (as medidas são proporcionais); o `sizes` da imagem continua por uso (o herói passa o seu, que vai no preload). | Uma moldura só, sem raio fixo. |
| M6 | **Desempenho e HTML estático:** as molduras são só CSS no mesmo HTML do prerender (sem estado, sem efeito): a hidratação vê o mesmo HTML, CLS 0 (a altura vem do `width`/`height` da imagem), o LCP continua a captura do herói, e nada novo anima (só `transform`/`opacity` seguem animados). | Sub-projeto 18. |

`LaptopFrame` (MacBook) não muda: o pedido é sobre os celulares e o iPad.

## 4. Plano (um commit por passo)

- **T1** Spec (este arquivo).
- **T2** Faixas no mesmo modelo (`marquee.tsx`) e teste unitário que trava o mesmo estilo nas duas.
- **T3** Molduras (`device-frame.tsx` e os usos em `hero.tsx`, `features.tsx`, `mobile-app.tsx`) e teste unitário da estrutura (ilha, botões `aria-hidden`, imagem com `width`/`height`).
- **T4** E2E: a cor e a fonte iguais nas duas faixas no navegador; rodar a suíte inteira (portas 4174, 3334 e 54399 livres).
- **T5** Capturas de antes e depois (`docs/equipe/capturas/sp21/`, fora do git), Lighthouse no celular (mediana de 3) e HANDOFF.

## 5. Critérios de aceite

- As duas faixas com fundo, cor, fonte, peso, tamanho e bolinhas iguais (conferido no navegador), cruzando em X em sentidos opostos; 2 termos inteiros à vista em cada uma a 360 e 390 px.
- Molduras de celular e iPad proporcionais em todos os tamanhos, com borda fina e uniforme, raio concêntrico, ilha em cápsula, metal e botões; nada cortado e sem rolagem horizontal a 360 px.
- Lint, typecheck, testes da web e E2E verdes; Lighthouse no celular com acessibilidade 100, CLS 0 e o LCP na captura do herói.
