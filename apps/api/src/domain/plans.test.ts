import { describe, expect, it } from 'vitest';
import { DAY_MS, daysLeft, deleteAtOf, effectivePlan, trialEndFrom, type SubscriptionState } from './plans';

const NOW = new Date('2026-12-02T15:00:00Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const sub = (over: Partial<SubscriptionState>): SubscriptionState => ({
  status: 'trial', plan: null, trialEndsAt: null, currentPeriodEnd: null, expiredAt: null, ...over,
});

describe('effectivePlan (sub-projeto 24, critério 1)', () => {
  it('chave desligada: tudo é Pro, até expirado (P11)', () => {
    expect(effectivePlan(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, false)).toBe('pro');
    expect(effectivePlan(sub({ status: 'active', plan: 'essential', currentPeriodEnd: at(DAY_MS) }), NOW, false)).toBe('pro');
  });

  it('sem linha (a demo, P10) é Pro', () => {
    expect(effectivePlan(null, NOW, true)).toBe('pro');
  });

  it('teste: Pro com 6 dias e 23 h; bloqueado aos 7 dias exatos e depois', () => {
    const started = at(-(6 * DAY_MS + 23 * HOUR));
    const trial = sub({ trialEndsAt: new Date(started.getTime() + 7 * DAY_MS) });
    expect(effectivePlan(trial, NOW, true)).toBe('pro');
    expect(effectivePlan(sub({ trialEndsAt: NOW }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ trialEndsAt: at(-1) }), NOW, true)).toBe('blocked');
  });

  it('teste que começa no lançamento (data nula, P12) é Pro', () => {
    expect(effectivePlan(sub({ trialEndsAt: null }), NOW, true)).toBe('pro');
  });

  it('ativo: o plano pago até o fim do período; depois, bloqueado', () => {
    expect(effectivePlan(sub({ status: 'active', plan: 'essential', currentPeriodEnd: at(HOUR) }), NOW, true)).toBe('essential');
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: at(HOUR) }), NOW, true)).toBe('pro');
    expect(effectivePlan(sub({ status: 'active', plan: 'pro', currentPeriodEnd: NOW }), NOW, true)).toBe('blocked');
  });

  it('expirado é bloqueado; cortesia é Pro sem vencimento', () => {
    expect(effectivePlan(sub({ status: 'expired', expiredAt: at(-HOUR) }), NOW, true)).toBe('blocked');
    expect(effectivePlan(sub({ status: 'courtesy' }), NOW, true)).toBe('pro');
  });
});

describe('deleteAtOf e daysLeft', () => {
  it('bloqueado: 30 dias depois do fim do acesso, mesmo antes de a rotina gravar o `expired`', () => {
    expect(deleteAtOf(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, true)).toEqual(at(29 * DAY_MS));
    expect(deleteAtOf(sub({ trialEndsAt: at(-2 * DAY_MS) }), NOW, true)).toEqual(at(28 * DAY_MS));
  });

  it('nulo quando não está bloqueado ou com a chave desligada', () => {
    expect(deleteAtOf(sub({ trialEndsAt: at(DAY_MS) }), NOW, true)).toBeNull();
    expect(deleteAtOf(sub({ status: 'expired', expiredAt: at(-DAY_MS) }), NOW, false)).toBeNull();
  });

  it('dias restantes arredondados para cima, nunca negativos', () => {
    expect(daysLeft(at(6 * DAY_MS + 23 * HOUR), NOW)).toBe(7);
    expect(daysLeft(at(HOUR), NOW)).toBe(1);
    expect(daysLeft(at(-HOUR), NOW)).toBe(0);
    expect(trialEndFrom(NOW)).toEqual(at(7 * DAY_MS));
  });
});
