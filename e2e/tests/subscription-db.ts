import type { Page } from '@playwright/test';
import pg from 'pg';

const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgresql://fincontrol:fincontrol@localhost:5435/fincontrol_test';

/** O id da conta logada, da sessão do Supabase guardada no navegador. */
export function currentUserId(page: Page): Promise<string> {
  return page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? '';
      if (/^sb-.+-auth-token$/.test(key)) return (JSON.parse(localStorage.getItem(key) ?? '{}') as { user: { id: string } }).user.id;
    }
    throw new Error('Sem sessão no navegador');
  });
}

/**
 * Troca o plano direto no banco de teste (o pagamento chega no próximo sub-projeto). A linha nasce no primeiro acesso
 * da conta à API: sem ela, o UPDATE não pegaria nada e o teste seguiria com a conta em teste, então falha alto.
 */
export async function setPlan(userId: string, plan: 'essential' | 'pro' | 'expired'): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    let updated;
    if (plan === 'expired') {
      updated = await client.query(
        `UPDATE subscriptions SET status = 'expired', plan = NULL, billing_cycle = NULL, trial_ends_at = NULL,
           current_period_end = NULL, expired_at = now() - interval '18 days' WHERE user_id = $1`,
        [userId],
      );
    } else {
      updated = await client.query(
        `UPDATE subscriptions SET status = 'active', plan = $2, billing_cycle = 'monthly',
           current_period_end = now() + interval '30 days', expired_at = NULL WHERE user_id = $1`,
        [userId, plan],
      );
    }
    if (updated.rowCount !== 1) throw new Error(`Sem assinatura no banco para ${userId}`);
  } finally {
    await client.end();
  }
}

/** Simula o cartão cadastrado (sub-projeto 25): a conta aguardando pagamento entra no teste de 7 dias. */
export async function startTrial(userId: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const updated = await client.query(
      `UPDATE subscriptions SET status = 'trial', plan = 'pro', billing_cycle = 'monthly', trial_ends_at = now() + interval '7 days'
       WHERE user_id = $1 AND status = 'incomplete'`,
      [userId],
    );
    if (updated.rowCount !== 1) throw new Error(`Conta ${userId} não estava aguardando pagamento`);
  } finally {
    await client.end();
  }
}
