# Sub-projeto 26: upgrade do anual com desconto proporcional (design)

Data: 2026-12-08 · Decisão do usuário: Essencial R$ 10,99/mês e Pro R$ 19,99/mês (já no código); anual = "pague 10, leve 12"
(Essencial R$ 109,90/ano, R$ 9,16/mês; Pro R$ 199,90/ano, R$ 16,66/mês); quem está no anual do Essencial e passa para o
Pro ganha desconto.

## Problema
Hoje (M7) o upgrade Essencial -> Pro vale na hora e o valor novo só entra na próxima cobrança. No anual do cartão isso dá
até 12 meses de Pro pagando o Essencial. No anual do Pix não há caminho de upgrade com desconto.

## Regras
- U1. Upgrade Essencial ANUAL -> Pro ANUAL (cartão ou Pix, status active): cobra agora só a diferença proporcional:
  diferença = round((19990 - 10990) * diasRestantes / diasDoPeriodo) centavos, com diasRestantes contados em dias de
  São Paulo até current_period_end (mínimo 1 dia; mínimo cobrado R$ 1,00; se faltar menos de 1 dia, não oferecer e
  agendar para a renovação).
- U2. Pagamento da diferença: pagamento ÚNICO, à escolha da pessoa: Pix (API de Orders, QR na tela) ou cartão
  (Card Payment Brick, Payments API, pagamento avulso). Nunca guardar dado de cartão.
- U3. Só depois do pagamento aprovado (aviso do MP lido na fonte, idempotente): plano = pro na hora, current_period_end
  NÃO muda, e a renovação passa a R$ 199,90: no cartão, updatePreapproval(amount 19990, 12 meses) ANTES de aplicar; no
  Pix, a próxima renovação já é o Pro anual.
- U4. Enquanto a diferença não for paga, nada muda (continua Essencial). Pedido de diferença vence em 30 min (Pix).
- U5. Trial (cartão): continua como hoje (troca imediata, sem cobrança, primeira cobrança já no plano novo).
- U6. Mensal: continua como hoje (Pro na hora, próxima cobrança R$ 19,99).
- U7. Essencial anual -> Pro MENSAL: não oferecer upgrade imediato; vira troca agendada para a renovação (como hoje).
- U8. Tela: em /planos e no Perfil, para quem está no Essencial anual, o botão do Pro anual mostra "Mudar para o Pro por
  R$ X,XX agora" com a conta explicada ("você paga só a diferença dos N dias que faltam; o vencimento continua em
  dd/mm/aaaa"). O site público mostra os preços da fonte única (PLAN_PRICES_CENTS) e explica o desconto no FAQ.
- U9. Cobrança desligada (BILLING_ENFORCED ausente): rotas respondem 503, como as outras de pagamento.

## Fora do escopo
Crédito proporcional em downgrade; reembolso; upgrade no mensal com proporcional.

## Critérios de aceite
1. Cálculo: testes com 365, 182 e 30 dias restantes (R$ 90,00, R$ 44,88, R$ 7,40) e bordas (menos de 1 dia; ano bissexto).
2. Pix e cartão avulso: aprovado -> Pro na hora, vencimento igual; recusado -> continua Essencial; aviso repetido não
   cobra nem aplica duas vezes.
3. Cartão: a assinatura no MP vai para R$ 199,90 antes de aplicar o Pro; falha no MP -> nada muda.
4. Sem dado de cartão em log ou banco; travas por conta como no SP25; 390 e 1440 px sem rolagem lateral.
5. Site público com os preços da fonte única e o FAQ do desconto.
