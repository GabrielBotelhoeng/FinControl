import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../src/infra/auth-admin';
import { createLogger } from '../src/infra/logger';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { seedBankRatesFromFixture } from './helpers/bank-rates';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';

const { app, authAdmin } = buildTestApp();
const SECRET = process.env.CRON_SECRET!;
const DAY = 24 * 60 * 60 * 1000;

describe('conta demo', () => {
  beforeEach(resetDb);

  it('só usuário anônimo pode gerar a demo', async () => {
    const user = await newUser();
    expect((await request(app).post('/api/v1/demo/seed').set(user.auth)).status).toBe(403);
  });

  it('gera 6 meses de dados coerentes, uma única vez', async () => {
    const visitor = await newUser({ isAnonymous: true });
    expect((await request(app).post('/api/v1/demo/seed').set(visitor.auth)).body).toEqual({ seeded: true });
    expect((await request(app).post('/api/v1/demo/seed').set(visitor.auth)).body).toEqual({ seeded: false });

    const accounts = await request(app).get('/api/v1/accounts').set(visitor.auth);
    expect(accounts.body).toHaveLength(4);

    // Cartão "Cartão principal" (Tarefa 9): limite consumido (há compras não pagas) e nenhuma fatura vencida.
    const card = (accounts.body as { id: string; type: string; card: { limitAvailable: number } | null }[]).find(
      (a) => a.type === 'credit_card',
    );
    expect(card?.card?.limitAvailable).toBeLessThan(800000);

    const summary = await request(app).get('/api/v1/dashboard/summary').set(visitor.auth);
    expect(summary.body.totalBalance).toBeGreaterThan(0);
    expect(summary.body.overdueCount).toBe(1);
    expect(summary.body.upcoming.some((t: { description: string }) => t.description === 'IPVA (parcela)')).toBe(true);
    // Comprometimento de renda (decisão R15): a parcela da compra em 10x que cai na fatura do mês corrente.
    expect(summary.body.health.debtCommitment).toBeGreaterThan(0);

    const invoices = await request(app).get(`/api/v1/cards/${card!.id}/invoices`).set(visitor.auth);
    expect(invoices.body.length).toBeGreaterThan(0);
    expect(invoices.body.some((i: { status: string }) => i.status === 'overdue')).toBe(false);

    // Financiamento do carro (Parte B, D5): 12 de 48 pagas, comparado com o Banco do Brasil quando há taxas.
    await seedBankRatesFromFixture('bcb-veiculos-2026-10-23.json');
    const loans = (await request(app).get('/api/v1/loans').set(visitor.auth)).body;
    expect(loans).toHaveLength(1);
    expect(loans[0]).toMatchObject({ name: 'Financiamento do carro', installmentsPaid: 12, installmentsTotal: 48 });
    const loan = (await request(app).get(`/api/v1/loans/${loans[0].id}`).set(visitor.auth)).body;
    expect(loan).toMatchObject({ remainingCount: 36, comparison: { bank: { position: 7 } } });

    // Sub-projeto 3: orçamento com alguma categoria perto ou estourada, e duas metas (uma no ritmo, outra atrasada).
    const budgets = (await request(app).get('/api/v1/budgets').set(visitor.auth)).body;
    expect(budgets.items).toHaveLength(4);
    expect(budgets.items.some((i: { status: string }) => i.status === 'near')).toBe(true);
    expect(budgets.items.some((i: { status: string }) => i.status === 'over')).toBe(true);
    const goals = (await request(app).get('/api/v1/goals').set(visitor.auth)).body;
    expect(goals.map((g: { status: string }) => g.status).sort()).toEqual(['late', 'on_track', 'reached']);
    expect(summary.body.budget).toMatchObject({ overCount: 1 });

    const evolution = await request(app).get('/api/v1/dashboard/evolution?months=6').set(visitor.auth);
    for (const point of evolution.body as { income: number; expense: number }[]) {
      expect(point.income).toBeGreaterThan(0);
      expect(point.expense).toBeGreaterThan(0);
    }

    // Sub-projeto 4: o relatório da demo sai completo, com dívida de cartão e de empréstimo, e o painel soma as duas.
    const report = (await request(app).get('/api/v1/reports?from=2026-11&to=2026-11').set(visitor.auth)).body;
    expect(report.expenseByCategory.length).toBeGreaterThan(2);
    expect(report.topExpenses.length).toBeGreaterThan(0);
    const lastDebt = report.debts.at(-1);
    expect(lastDebt.cards).toBeGreaterThan(0);
    expect(lastDebt.loans).toBe(loan.outstanding);
    expect(summary.body.debts.cards).toBeGreaterThan(0);

    // Sub-projeto 6 (V13): a luz em aberto com juros e o crediário em acordo (entrada e 1ª parcela pagas).
    const debts = (await request(app).get('/api/v1/debts').set(visitor.auth)).body;
    expect(debts.map((d: { name: string; status: string }) => [d.name, d.status])).toEqual([
      ['Crediário da loja de móveis', 'agreement'], ['Conta de luz atrasada', 'open'],
    ]);
    expect(debts[0]).toMatchObject({ original: 240000, discounts: 30000, paid: 60000, balance: 150000 });
    expect(debts[1]).toMatchObject({ original: 18740, interest: 2650, balance: 21390 });
    expect(summary.body.debts).toEqual({
      cards: summary.body.debts.cards, loans: loan.outstanding, others: 171390, total: summary.body.debts.cards + loan.outstanding + 171390,
    });

    // Sub-projeto 11 (B13): o carro do financiamento e a previdência; o patrimônio fecha com o painel.
    const netWorth = (await request(app).get('/api/v1/net-worth').set(visitor.auth)).body;
    expect(netWorth.assets.items.map((a: { name: string; value: number }) => [a.name, a.value])).toEqual([['Carro', 4000000], ['Previdência privada', 1350000]]);
    expect(netWorth.total).toBe(netWorth.accounts.total + 5350000 - netWorth.debts.total);
    expect(summary.body.netWorth).toBe(netWorth.total);

    // Sub-projeto 15 (U11): Alimentação com Mercado, Restaurante e Delivery, e o detalhe delas no relatório.
    const expenseCategories = (await request(app).get('/api/v1/categories?type=expense').set(visitor.auth)).body as { id: string; name: string; parentId: string | null }[];
    const foodId = expenseCategories.find((c) => c.name === 'Alimentação')!.id;
    expect(expenseCategories.filter((c) => c.parentId === foodId).map((c) => c.name).sort()).toEqual(['Delivery', 'Mercado', 'Restaurante']);
    const foodRow = report.expenseByCategory.find((c: { name: string }) => c.name === 'Alimentação');
    expect(foodRow.subcategories.map((s: { name: string }) => s.name).sort()).toEqual(['Delivery', 'Mercado', 'Restaurante']);

    // Sub-projeto 13 (T10): "passeios" junta Restaurante (Alimentação, no cartão) com Cinema e Lazer (Lazer).
    expect((await request(app).get('/api/v1/tags').set(visitor.auth)).body).toEqual([{ name: 'passeios', count: 42 }]);

    // Sub-projeto 5 (N11): a central mostra todos os tipos de aviso, com a vencida no topo.
    const notes = (await request(app).get('/api/v1/notifications').set(visitor.auth)).body;
    const kinds = new Set(notes.items.map((n: { kind: string }) => n.kind));
    for (const kind of ['bill_overdue', 'bill_due', 'budget_near', 'budget_over', 'goal_reached']) expect(kinds.has(kind), kind).toBe(true);
    expect(notes.items[0].priority).toBe(1);
    expect(notes.unreadCount).toBe(notes.items.length);
  });
});

describe('limpeza agendada das demos', () => {
  beforeEach(resetDb);

  async function profile(isDemo: boolean, ageDays: number) {
    const id = randomUUID();
    await testDb.profile.create({ data: { id, name: 'X', isDemo, createdAt: new Date(FIXED_NOW.getTime() - ageDays * DAY) } });
    return id;
  }

  it('o seed é atômico: se falhar no meio, nada fica gravado e a demo pode ser gerada de novo', async () => {
    // O seed lê o relógio no início e de novo ao materializar as recorrências, depois de já ter gravado
    // contas, recorrências e lançamentos. Falhar nessa 2ª leitura simula um erro no meio do caminho.
    let failOnCall = 0;
    let calls = 0;
    const clock = () => {
      calls += 1;
      if (calls === failOnCall) throw new Error('falha simulada no meio do seed');
      return FIXED_NOW;
    };
    const { app: flaky } = buildTestApp({ clock });
    const visitor = await newUser({ isAnonymous: true });

    calls = 0;
    failOnCall = 2;
    expect((await request(flaky).post('/api/v1/demo/seed').set(visitor.auth)).status).toBe(500);
    failOnCall = 0;

    expect((await request(flaky).get('/api/v1/accounts').set(visitor.auth)).body).toEqual([]);
    expect(await testDb.transaction.count({ where: { userId: visitor.id } })).toBe(0);
    expect((await request(flaky).post('/api/v1/demo/seed').set(visitor.auth)).body).toEqual({ seeded: true });
    expect((await request(flaky).get('/api/v1/accounts').set(visitor.auth)).body).toHaveLength(4);
  });

  it('dois seeds simultâneos do mesmo visitante geram a demo uma única vez', async () => {
    const visitor = await newUser({ isAnonymous: true });
    await request(app).get('/api/v1/me').set(visitor.auth); // provisiona antes, como o app faz
    const results = await Promise.all([1, 2, 3].map(() => request(app).post('/api/v1/demo/seed').set(visitor.auth)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.filter((r) => r.body.seeded === true)).toHaveLength(1);
    expect((await request(app).get('/api/v1/accounts').set(visitor.auth)).body).toHaveLength(4);
  });

  it('apaga só demos com mais de 7 dias', async () => {
    const oldDemo = await profile(true, 8);
    await profile(true, 1);
    await profile(false, 30);
    const res = await request(app).get('/api/v1/internal/cron/cleanup-demo').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 1, anonymousDeleted: 0, anonymousFailed: 0, notificationsPurged: 0 });
    expect(authAdmin.deleted).toEqual([oldDemo]);
    expect(await testDb.profile.count()).toBe(2);
  });

  it('exige o segredo do cron', async () => {
    expect((await request(app).get('/api/v1/internal/cron/cleanup-demo')).status).toBe(401);
    expect((await request(app).post('/api/v1/internal/cron/cleanup-demo').set('Authorization', 'Bearer errado')).status).toBe(401);
  });
});

describe('logins anônimos sem perfil (SP29)', () => {
  const login = (over: Partial<AuthUser> = {}, days = 8): AuthUser => ({
    id: crypto.randomUUID(), isAnonymous: true, hasEmail: false, createdAt: new Date(FIXED_NOW.getTime() - days * DAY), ...over,
  });
  const run = (target: typeof app) => request(target).get('/api/v1/internal/cron/cleanup-demo').set('Authorization', `Bearer ${SECRET}`).expect(200);
  beforeEach(resetDb);

  it('apaga só o anônimo, sem e-mail, sem perfil e com mais de 7 dias', async () => {
    const built = buildTestApp();
    const orphan = login();
    const withProfile = login();
    await testDb.profile.create({ data: { id: withProfile.id, name: 'Visitante', isDemo: true, createdAt: new Date(FIXED_NOW.getTime() - DAY) } });
    built.authAdmin.users.push(login({ hasEmail: true }), login({ isAnonymous: false }), login({}, 6), login({}, 7), login({ createdAt: new Date(Number.NaN) }), withProfile, orphan);
    expect((await run(built.app)).body).toMatchObject({ deleted: 0, anonymousDeleted: 1, anonymousFailed: 0 });
    expect(built.authAdmin.deleted).toEqual([orphan.id]);
  });

  it('acha os antigos além da primeira página e respeita o limite por rodada', async () => {
    const built = buildTestApp();
    built.authAdmin.users.push(...Array.from({ length: 450 }, () => login({ isAnonymous: false, hasEmail: true })), ...Array.from({ length: 60 }, () => login()));
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 50, anonymousFailed: 0 });
    expect(built.authAdmin.deleted).toHaveLength(50);
  });

  it('relê antes de apagar: quem ganhou e-mail no meio fica; quem já sumiu (404) conta como apagado', async () => {
    const built = buildTestApp();
    const converted = login();
    const gone = login();
    built.authAdmin.users.push(converted, gone);
    built.authAdmin.getUser = async (id) => (id === converted.id ? { ...converted, hasEmail: true } : null);
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 1, anonymousFailed: 0 });
    expect(built.authAdmin.deleted).toEqual([]);
  });

  it('uma falha não para as outras, e a listagem fora do ar não derruba a rotina; o log só tem contagens', async () => {
    const logger = createLogger('silent');
    const lines = [vi.spyOn(logger, 'info'), vi.spyOn(logger, 'error')];
    const built = buildTestApp({ logger });
    const users = [login(), login()];
    built.authAdmin.users.push(...users);
    built.authAdmin.failNext = true;
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 1, anonymousFailed: 1 });
    built.authAdmin.failList = true;
    expect((await run(built.app)).body).toMatchObject({ deleted: 0, anonymousDeleted: 0, notificationsPurged: 0 });
    const logged = JSON.stringify(lines.flatMap((l) => l.mock.calls as unknown[][]).filter((c) => String(c[1]).includes('logins anônimos')));
    expect(logged).toContain('"anonymousDeleted":1,"anonymousFailed":1');
    expect(logged).toContain('falha ao procurar');
    for (const u of users) expect(logged).not.toContain(u.id);
  });

  it('perfil criado entre a varredura e a exclusão: o login fica, com o perfil (CodeRabbit PR #52)', async () => {
    const built = buildTestApp();
    const back = login();
    built.authAdmin.users.push(back);
    built.authAdmin.getUser = async () => {
      await testDb.profile.create({ data: { id: back.id, name: 'Voltou', isDemo: true, createdAt: FIXED_NOW } });
      return back;
    };
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 0, anonymousFailed: 0 });
    expect(built.authAdmin.deleted).toEqual([]);
    expect(await testDb.profile.count({ where: { id: back.id } })).toBe(1);
    expect(await testDb.deletedUser.count({ where: { id: back.id } })).toBe(0);
  });

  it('visitante que volta durante a exclusão no Auth recebe 401 e não cria perfil (CodeRabbit PR #52)', async () => {
    const built = buildTestApp();
    const visitor = await newUser({ isAnonymous: true });
    built.authAdmin.users.push(login({ id: visitor.id }));
    let during = 0;
    built.authAdmin.deleteUser = async () => {
      during = (await request(built.app).get('/api/v1/me').set(visitor.auth)).status;
    };
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 1, anonymousFailed: 0 });
    expect(during).toBe(401);
    expect(await testDb.profile.count({ where: { id: visitor.id } })).toBe(0);
  });

  it('Auth falhou: a marca nova sai, para o visitante não ficar bloqueado, e a rodada seguinte tenta de novo', async () => {
    const built = buildTestApp();
    const orphan = login();
    built.authAdmin.users.push(orphan);
    built.authAdmin.failNext = true;
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 0, anonymousFailed: 1 });
    expect(await testDb.deletedUser.count({ where: { id: orphan.id } })).toBe(0);
    expect((await run(built.app)).body).toMatchObject({ anonymousDeleted: 1, anonymousFailed: 0 });
  });
});
