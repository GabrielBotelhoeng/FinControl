import { describe, expect, it } from 'vitest';
import { cardSchema, changePlanSchema, PLAN_PRICES_CENTS, planFromPrice, pixSchema, subscribeSchema } from './subscription';

describe('preços e planos (sub-projeto 25)', () => {
  it('os quatro preços do P1, em centavos', () => {
    expect(PLAN_PRICES_CENTS).toEqual({ essential: { monthly: 1099, yearly: 10990 }, pro: { monthly: 1999, yearly: 19990 } });
  });

  it('acha o plano pelo valor e pela frequência da assinatura do Mercado Pago', () => {
    expect(planFromPrice(1999, 1)).toEqual({ plan: 'pro', cycle: 'monthly' });
    expect(planFromPrice(10990, 12)).toEqual({ plan: 'essential', cycle: 'yearly' });
    expect(planFromPrice(1999, 12)).toBeNull();
    expect(planFromPrice(null, 1)).toBeNull();
  });

  it('valida o corpo das rotas', () => {
    expect(subscribeSchema.parse({ plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242' })).toEqual({
      plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242',
    });
    expect(subscribeSchema.safeParse({ plan: 'pro', cycle: 'monthly', cardToken: 'tok_1', cardLast4: '4242424242424242' }).success).toBe(false);
    expect(subscribeSchema.safeParse({ plan: 'gratis', cycle: 'monthly', cardToken: 'tok_1' }).success).toBe(false);
    expect(pixSchema.safeParse({ plan: 'essential' }).success).toBe(true);
    expect(changePlanSchema.safeParse({ plan: 'pro', cycle: 'yearly' }).success).toBe(true);
    expect(cardSchema.safeParse({ cardToken: '' }).success).toBe(false);
  });
});
