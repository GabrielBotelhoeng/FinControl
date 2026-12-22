import type { SubscriptionDTO } from '@fincontrol/shared';
import { describe, expect, it } from 'vitest';
import { PRO_SUBSCRIPTION } from '../../test/fakes';
import { rememberedPlan, rememberPlan } from './plan-memory';

const PRO = PRO_SUBSCRIPTION;
const ESSENTIAL: SubscriptionDTO = { ...PRO, status: 'active', plan: 'essential', enforced: true };
const BLOCKED: SubscriptionDTO = { ...PRO, status: 'expired', plan: 'blocked', enforced: true };
const INCOMPLETE: SubscriptionDTO = { ...PRO, status: 'incomplete', plan: 'blocked', enforced: true };

describe('lembrança do plano com duas abas (CodeRabbit, PR #53)', () => {
  it.each([['bloqueio', BLOCKED], ['espera do pagamento', INCOMPLETE]])('uma resposta pedida antes do %s não traz a lembrança de volta', (_name, closed) => {
    rememberPlan('u1', PRO, 100);
    rememberPlan('u1', closed, 300);
    rememberPlan('u1', PRO, 200);
    expect(rememberedPlan('u1')).toBeNull();
  });

  it('no mesmo instante, vale o bloqueio, em qualquer ordem', () => {
    rememberPlan('u1', PRO, 100);
    rememberPlan('u1', BLOCKED, 100);
    expect(rememberedPlan('u1')).toBeNull();
    rememberPlan('u1', PRO, 100);
    expect(rememberedPlan('u1')).toBeNull();
  });

  it('pagou depois do bloqueio: a resposta mais nova volta a lembrar, e o bloqueio antigo não a apaga', () => {
    rememberPlan('u1', BLOCKED, 100);
    rememberPlan('u1', PRO, 200);
    rememberPlan('u1', BLOCKED, 150);
    expect(rememberedPlan('u1')).toBe('pro');
  });

  it('entre dois planos liberados, também vale o mais novo', () => {
    rememberPlan('u1', ESSENTIAL, 200);
    rememberPlan('u1', PRO, 100);
    expect(rememberedPlan('u1')).toBe('essential');
  });

  it('um valor estragado no aparelho é trocado pela próxima resposta', () => {
    localStorage.setItem('fincontrol-plano', '{estragado');
    expect(rememberedPlan('u1')).toBeNull();
    rememberPlan('u1', PRO, 100);
    expect(rememberedPlan('u1')).toBe('pro');
  });

  it('um carimbo no futuro (relógio do aparelho corrigido) não prende a lembrança', () => {
    rememberPlan('u1', BLOCKED, Date.now() + 86_400_000);
    rememberPlan('u1', PRO, Date.now());
    expect(rememberedPlan('u1')).toBe('pro');
  });
});
