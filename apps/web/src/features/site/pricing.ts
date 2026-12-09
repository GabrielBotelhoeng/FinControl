import { APP_PLANS, type AppPlan } from '../subscription/app-plans';

/**
 * A cobrança já está ligada em produção? Falso até o lançamento: o site mostra os preços da fonte única (Essencial e
 * Pro), mas avisa que hoje tudo é grátis, e o JSON-LD continua anunciando só a oferta grátis (para o Google não mostrar
 * preço enquanto o app é grátis). Virar para `true` faz parte de ligar a cobrança (checklist do lançamento no HANDOFF);
 * o `seo.test.ts` obriga a trocar as ofertas do `index.html` junto.
 */
export const BILLING_LIVE = false;

export type Billing = 'monthly' | 'yearly';

export type SitePlan = AppPlan & { tagline: string; highlight: boolean };

const TAGLINES: Record<AppPlan['id'], string> = {
  essential: 'O dia a dia organizado: contas, cartões, orçamento e metas.',
  pro: 'Tudo do Essencial, com o assistente de IA e as ferramentas avançadas.',
};

/** Os planos do site são os do app (sub-projeto 26): mesmos nomes, recursos e preços de `PLAN_PRICES_CENTS`. */
export const SITE_PLANS: SitePlan[] = APP_PLANS.map((plan) => ({ ...plan, tagline: TAGLINES[plan.id], highlight: plan.id === 'pro' }));

/** Meses de graça no anual em relação a pagar 12 mensalidades ("pague 10, leve 12" dá 2). */
export const freeMonthsOnYearly = (plan: AppPlan) => Math.round(12 - plan.yearlyCents / plan.monthlyCents);

type Offer = { name: string; price: string; priceCurrency: 'BRL' };

const reais = (cents: number) => (cents / 100).toFixed(2);

/** As ofertas do JSON-LD (`SoftwareApplication.offers` do `index.html`) para cada estado de `BILLING_LIVE`. */
export function siteOffers(live: boolean): Offer[] {
  if (!live) return [{ name: 'Grátis', price: '0.00', priceCurrency: 'BRL' }];
  return SITE_PLANS.flatMap((plan) => [
    { name: `${plan.name} mensal`, price: reais(plan.monthlyCents), priceCurrency: 'BRL' as const },
    { name: `${plan.name} anual`, price: reais(plan.yearlyCents), priceCurrency: 'BRL' as const },
  ]);
}
