// Do caminho sem zod: o site (pedaço de entrada) também usa esta lista (sub-projeto 18, E10; sub-projeto 26).
import { PLAN_PRICES_CENTS, type PaidPlan } from '@fincontrol/shared/prices';

/**
 * Planos e preços (sub-projeto 24, P1 e P2), em centavos. Lista única: o app (/planos) e o site (sub-projeto 26)
 * mostram estes nomes, recursos e preços.
 */
export type AppPlan = { id: PaidPlan; name: string; monthlyCents: number; yearlyCents: number; features: string[] };

export const APP_PLANS: AppPlan[] = [
  {
    id: 'essential',
    name: 'Essencial',
    monthlyCents: PLAN_PRICES_CENTS.essential.monthly,
    yearlyCents: PLAN_PRICES_CENTS.essential.yearly,
    features: [
      'Contas, cartões e faturas',
      'Lançamentos, recorrências, categorias, subcategorias e tags',
      'Orçamento e metas',
      'Calendário e avisos de vencimento no celular',
      'Importação de extrato (OFX e CSV)',
      'Resumo do mês e relatórios na tela',
      'App instalável no celular',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    monthlyCents: PLAN_PRICES_CENTS.pro.monthly,
    yearlyCents: PLAN_PRICES_CENTS.pro.yearly,
    features: [
      'Tudo do Essencial',
      'Assistente com IA',
      'Relatórios em PDF e Excel, com as análises',
      'Patrimônio',
      'Dívidas com plano de quitação',
      'Empréstimos com a comparação do Banco Central',
    ],
  },
];

/** Quanto o anual sai por mês, arredondado para cima, para nunca anunciar mais barato do que é (R$ 109,90 → R$ 9,16). */
export const yearlyPerMonthCents = (plan: AppPlan) => Math.ceil(plan.yearlyCents / 12);
