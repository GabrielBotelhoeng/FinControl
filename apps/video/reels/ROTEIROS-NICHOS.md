# Roteiros dos nichos "agradar" e "salário" (proposta de 2026-12-22, aguardando aprovação dos ganchos)

Mesmo acabamento do reel "ressaca": corpo único com 3 ganchos, voz Gemini (Aoede), plano herói 3D, Thunder, -14 LUFS, sem preços. Duração prevista: 25 a 29 s, a confirmar com a voz gravada.
Todo número do app foi conferido nas capturas da demo (`assets/capturas/`). Os valores das notificações de Pix são ilustrativos.
Depois da aprovação, as falas entram em `roteiro.json` e os planos em `planos.json`.

## Reel "agradar": endividado para agradar os outros

| Gancho | POV no topo | Fala | Cena |
|---|---|---|---|
| A | POV: o presente foi seu, a dívida também | "O aniversário foi dela. A fatura é sua até março." | IA: entrega o presente sorrindo; corte para a mesma pessoa vendo o celular |
| B (recomendado) | POV: você pagando a mesa inteira de novo | "Deixa que eu pago! ... Com que dinheiro?" | IA: levanta o cartão na mesa do bar, amigos comemoram; o sorriso some |
| C | POV: chamaram pra mais um rolê | "Você não é rico. Você só não sabe dizer não." | IA: olha o convite no celular e suspira |

| Fala do corpo | Na tela |
|---|---|
| "Foi o presente no cartão," | Pix e compras caindo como notificação |
| "o jantar pra não ficar feio," | cena de restaurante |
| "e a vaquinha que você nem queria." | celular na mão, selo "R$ ???" |
| "Calma. O FinControl mostra a conta real." | monitor com o app, depois plano herói 3D |
| "Fatura aberta? {R$ 716}, compra por compra." | `fatura-aberta`: contador R$ 716 (valor R$ 716,10) |
| "Parcela? Tá na quarta de dez." | `fatura-aberta`: Notebook 4/10, anel no selo |
| "E se já virou dívida, ele simula a ordem pra quitar." | `quitacao`: Avalanche, 27 meses, com o selo "simulação" |
| "Testa grátis. O link tá na bio!" | tela final: "Saiba até onde / dá pra bancar" |

## Reel "salário": o salário que some

| Gancho | POV no topo | Fala | Cena |
|---|---|---|---|
| A | POV: dia 12 e você contando moeda | "Dia cinco: caiu o salário. Dia doze: cadê?" | IA: comemora com o celular; corte para moedas na mesa |
| B (recomendado) | POV: sobrou mês no fim do salário | "Seu salário não some. Ele vaza." | IA: vira a carteira vazia na mesa da cozinha |
| C | POV: caiu o salário e já foi | "Pra onde foi seu último salário? Chuta." | IA: encara a câmera e dá de ombros |

| Fala do corpo | Na tela |
|---|---|
| "Foi o aluguel, o mercado," | cenas curtas, notificações |
| "aquela assinatura que você esqueceu," | notificação de streaming |
| "e um monte de Pix pequenininho." | pilha de Pix, selo "R$ ???" |
| "Respira. O FinControl mostra o caminho do dinheiro." | monitor com o app, depois plano herói 3D |
| "Quanto entrou, quanto saiu: tá na tela." | `painel`: Receitas R$ 8.159,60 e Despesas R$ 6.148,40. A renda da demo não é falada, para não afastar quem ganha menos |
| "Conta que ainda vai vencer? Já tá na lista." | `lancamentos`: Conta de luz, 24/12, R$ 189,90, pendente |
| "Alimentação em {91%} do limite? Ele avisa antes de estourar." | `orc-alimentacao`: "Perto do limite (91%)" |
| "Testa grátis. O link tá na bio!" | tela final: "Veja pra onde / vai o salário" |

## Clipes por IA (cerca de 22 min cada no Colab grátis)

- "agradar": cartão levantado na mesa do bar; presente entregue; pessoa vendo a fatura; pessoa vendo o convite.
- "salário": comemoração com o celular; moedas na mesa; carteira vazia na cozinha; pessoa dando de ombros.
- Gerar só os do gancho aprovado primeiro; os outros vêm depois. O corpo usa clipes grátis do Mixkit e os que já existem.
