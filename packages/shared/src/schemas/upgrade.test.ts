import { describe, expect, it } from 'vitest';
import { yearlyUpgradeQuote, upgradeSchema } from './subscription';

/** Meio-dia em São Paulo (15:00 UTC) do dia dado. */
const sp = (d: string) => new Date(`${d}T15:00:00.000Z`);

describe('diferença proporcional do upgrade Essencial anual -> Pro anual (sub-projeto 26, U1)', () => {
  it('365, 182 e 30 dias restantes: R$ 90,00, R$ 44,88 e R$ 7,40', () => {
    expect(yearlyUpgradeQuote(sp('2027-12-08'), sp('2026-12-08'))).toEqual({ amountCents: 9000, daysLeft: 365, periodDays: 365 });
    expect(yearlyUpgradeQuote(sp('2027-12-08'), sp('2027-06-09'))).toMatchObject({ amountCents: 4488, daysLeft: 182 });
    expect(yearlyUpgradeQuote(sp('2027-12-08'), sp('2027-11-08'))).toMatchObject({ amountCents: 740, daysLeft: 30 });
  });

  it('conta os dias pelo calendário de São Paulo, não pelo fuso UTC', () => {
    // 23:30 em São Paulo de 07/11 é 02:30 UTC de 08/11: ainda faltam 31 dias, não 30.
    expect(yearlyUpgradeQuote(sp('2027-12-08'), new Date('2027-11-08T02:30:00.000Z'))).toMatchObject({ daysLeft: 31 });
  });

  it('menos de 1 dia (vence hoje) ou já vencido: não oferece', () => {
    expect(yearlyUpgradeQuote(new Date('2027-12-08T23:00:00.000Z'), sp('2027-12-08'))).toBeNull();
    expect(yearlyUpgradeQuote(sp('2027-12-07'), sp('2027-12-08'))).toBeNull();
  });

  it('mínimo cobrado de R$ 1,00', () => {
    // 1 dia de 365: 9000 / 365 = 24,66 centavos.
    expect(yearlyUpgradeQuote(sp('2027-12-09'), sp('2027-12-08'))).toEqual({ amountCents: 100, daysLeft: 1, periodDays: 365 });
  });

  it('ano bissexto: o período tem 366 dias', () => {
    expect(yearlyUpgradeQuote(sp('2028-03-01'), sp('2027-03-01'))).toEqual({ amountCents: 9000, daysLeft: 366, periodDays: 366 });
    expect(yearlyUpgradeQuote(sp('2028-03-01'), sp('2027-09-01'))).toMatchObject({ amountCents: Math.round((9000 * 182) / 366), periodDays: 366 });
  });

  it('nunca passa da diferença cheia, mesmo com o vencimento além de um ano', () => {
    expect(yearlyUpgradeQuote(sp('2029-12-08'), sp('2026-12-08'))).toMatchObject({ amountCents: 9000 });
  });
});

describe('corpo da rota de upgrade', () => {
  it('Pix ou cartão avulso com o token do Brick', () => {
    expect(upgradeSchema.parse({ method: 'pix' })).toEqual({ method: 'pix' });
    expect(upgradeSchema.parse({ method: 'card', cardToken: 'tok_1', paymentMethodId: 'visa', cardLast4: '4242' })).toEqual({
      method: 'card', cardToken: 'tok_1', paymentMethodId: 'visa', cardLast4: '4242',
    });
    expect(upgradeSchema.safeParse({ method: 'card', paymentMethodId: 'visa' }).success).toBe(false);
    expect(upgradeSchema.safeParse({ method: 'boleto' }).success).toBe(false);
    expect(upgradeSchema.safeParse({ method: 'card', cardToken: 'tok_1', paymentMethodId: 'visa', cardLast4: '4242424242424242' }).success).toBe(false);
  });
});
