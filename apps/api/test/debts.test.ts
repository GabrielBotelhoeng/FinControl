import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp } from './helpers/app';
import { newUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { createAccount } from './helpers/factories';

// Hoje nos testes é 2026-11-11 (FIXED_NOW).
const { app } = buildTestApp();

async function debtScenario(over: Record<string, unknown> = {}) {
  const user = await newUser();
  const checking = await createAccount(app, user, { name: 'Corrente', initialBalance: 500000 });
  const res = await request(app).post('/api/v1/debts').set(user.auth).send({
    name: 'Crediário', creditor: 'Loja de Móveis', kind: 'store', originalAmount: 100000, since: '2026-03-10', currentAmount: 130000, ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { user, checking, debt: res.body };
}

const agreementBody = (accountId: string, over: Record<string, unknown> = {}) => ({
  downPayment: 10000, installments: 4, installmentAmount: 20000, firstDueDate: '2026-12-05', accountId, ...over,
});

// Conexões deste banco na fila atrás da sessão `holder`, direta ou indiretamente (uma requisição pode esperar
// outra, que espera a trava). Como `holder` só trava a linha do teste, travas alheias no Postgres não contam.
async function waitingBehind(holder: number): Promise<number> {
  const rows = await testDb.$queryRaw<{ n: bigint }[]>`
    WITH RECURSIVE chain(pid) AS (
      SELECT ${holder}::int
      UNION
      SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
      WHERE a.datname = current_database()
    )
    SELECT count(*) - 1 AS n FROM chain`;
  return Number(rows[0]!.n);
}

/**
 * Corrida em ordem garantida (E-002, E-003): segura a trava de `lock` e dispara cada requisição só depois que a
 * anterior entrou na fila atrás dela. Solta a trava no fim e devolve as respostas na mesma ordem. Se a espera
 * falhar, as requisições em voo terminam aqui, não depois do teste.
 */
async function raceBehindLock(
  lock: (tx: Parameters<Parameters<typeof testDb.$transaction>[0]>[0]) => Promise<unknown>,
  requests: (() => PromiseLike<request.Response>)[],
): Promise<request.Response[]> {
  const inFlight: Promise<request.Response>[] = [];
  try {
    await testDb.$transaction(async (tx) => {
      await lock(tx);
      const holder = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
      for (const [i, send] of requests.entries()) {
        inFlight.push(Promise.resolve(send()));
        for (let t = 0; t < 200 && (await waitingBehind(holder)) < i + 1; t++) await new Promise((r) => setTimeout(r, 25));
        expect(await waitingBehind(holder)).toBeGreaterThanOrEqual(i + 1);
      }
    }, { timeout: 15_000 });
  } finally {
    await Promise.allSettled(inFlight);
  }
  return Promise.all(inFlight);
}

describe('dívidas com credores', () => {
  beforeEach(resetDb);

  it('cadastro com valor de hoje maior: juros e multas, saldo e situação em aberto (V4, V6)', async () => {
    const { debt } = await debtScenario();
    expect(debt).toMatchObject({
      name: 'Crediário', creditor: 'Loja de Móveis', kind: 'store', since: '2026-03-10',
      original: 100000, interest: 30000, discounts: 0, paid: 0, balance: 130000, status: 'open', agreement: null, lastAnchorDate: '2026-11-11',
    });
    expect(debt.timeline.map((i: { kind: string; delta: number | null }) => [i.kind, i.delta])).toEqual([['valuation', 30000], ['valuation', null]]);
  });

  it('sem valor de hoje, uma âncora só; "deve desde" no futuro dá 422', async () => {
    const { debt, user } = await debtScenario({ currentAmount: undefined });
    expect(debt).toMatchObject({ balance: 100000, interest: 0, lastAnchorDate: '2026-03-10' });
    const future = await request(app).post('/api/v1/debts').set(user.auth).send({
      name: 'X', creditor: 'Y', kind: 'other', originalAmount: 100, since: '2026-11-12',
    });
    expect(future.status).toBe(422);
  });

  it('pagamento avulso vira lançamento pago e desconta do saldo; maior que o saldo ou antes da última atualização dá 422 (V8)', async () => {
    const { user, checking, debt } = await debtScenario();
    const ok = await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 30000, date: '2026-11-11', accountId: checking.id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ paid: 30000, balance: 100000 });
    const tx = await testDb.transaction.findFirst({ where: { debtId: debt.id } });
    expect(tx).toMatchObject({ status: 'paid', type: 'expense', amount: 30000n, description: 'Pagamento Crediário' });
    const cat = await testDb.category.findUnique({ where: { id: tx!.categoryId! } });
    expect(cat!.name).toBe('Dívidas e acordos');

    const tooMuch = await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 100001, date: '2026-11-11', accountId: checking.id });
    expect(tooMuch.status).toBe(422);
    const early = await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 100, date: '2026-11-10', accountId: checking.id });
    expect(early.status).toBe(422);
  });

  it('apagar o pagamento em Lançamentos devolve o saldo (V3)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 30000, date: '2026-11-11', accountId: checking.id });
    const tx = await testDb.transaction.findFirst({ where: { debtId: debt.id } });
    expect((await request(app).delete(`/api/v1/transactions/${tx!.id}`).set(user.auth)).status).toBe(204);
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body).toMatchObject({ paid: 0, balance: 130000 });
  });

  it('atualizar o valor para menos conta como desconto; negociação não mexe no saldo (V5, V6)', async () => {
    const { user, debt } = await debtScenario();
    const v = await request(app).post(`/api/v1/debts/${debt.id}/valuations`).set(user.auth).send({ amount: 120000, note: 'Boleto novo' });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ balance: 120000, interest: 30000, discounts: 10000 });
    const n = await request(app).post(`/api/v1/debts/${debt.id}/notes`).set(user.auth).send({ text: 'Ofereceram 50% à vista', amount: 60000 });
    expect(n.status).toBe(201);
    expect(n.body.balance).toBe(120000);
    expect(n.body.timeline[0]).toMatchObject({ kind: 'note', text: 'Ofereceram 50% à vista', amount: 60000 });
  });

  it('acordo: entrada paga, parcelas pendentes, desconto e situação em acordo (V7)', async () => {
    const { user, checking, debt } = await debtScenario();
    const res = await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // total 10.000 + 4 × 20.000 = 90.000 contra saldo 130.000 → desconto 40.000; entrada paga.
    expect(res.body).toMatchObject({ discounts: 40000, paid: 10000, balance: 80000, status: 'agreement', nextDue: { date: '2026-12-05', amount: 20000 } });
    expect(res.body.agreement).toMatchObject({ total: 90000, downPayment: 10000, installments: 4, installmentAmount: 20000 });
    expect(res.body.agreement.schedule.map((s: { dueDate: string }) => s.dueDate)).toEqual(['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05']);
    const rows = await testDb.transaction.findMany({ where: { debtId: debt.id, status: 'pending' }, orderBy: { dueDate: 'asc' } });
    expect(rows[0]).toMatchObject({ description: 'Acordo Crediário (1/4)', installmentNumber: 1, installmentTotal: 4, amount: 20000n });

    // Com acordo ativo: outro acordo, atualizar valor e pagar avulso dão 422.
    expect((await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id))).status).toBe(422);
    expect((await request(app).post(`/api/v1/debts/${debt.id}/valuations`).set(user.auth).send({ amount: 1 })).status).toBe(422);
    expect((await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 1, date: '2026-11-11', accountId: checking.id })).status).toBe(422);

    // Pagar parcelas pelo fluxo normal quita a dívida.
    for (const r of rows) await request(app).post(`/api/v1/transactions/${r.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' });
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body).toMatchObject({ balance: 0, paid: 90000, status: 'paid_off', fraction: 1 });
  });

  it('parcela de acordo não pode ser apagada nem mudar de valor em Lançamentos (V8)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const row = await testDb.transaction.findFirst({ where: { debtId: debt.id, status: 'pending' } });
    expect((await request(app).delete(`/api/v1/transactions/${row!.id}`).set(user.auth)).status).toBe(422);
    expect((await request(app).patch(`/api/v1/transactions/${row!.id}`).set(user.auth).send({ amount: 1 })).status).toBe(422);
    // A conta que paga parcela pendente de acordo não pode ser arquivada.
    expect((await request(app).post(`/api/v1/accounts/${checking.id}/archive`).set(user.auth)).status).toBe(422);
  });

  it('parcela vencida deixa a situação em atraso', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id, { firstDueDate: '2026-11-11' }));
    await testDb.transaction.updateMany({ where: { debtId: debt.id, installmentNumber: 1 }, data: { dueDate: new Date('2026-11-01T00:00:00Z') } });
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body.status).toBe('late');
  });

  it('cancelar o acordo apaga as pendentes e ancora o saldo do momento', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const res = await request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ balance: 80000, status: 'open', agreement: null });
    expect(res.body.timeline[0]).toMatchObject({ kind: 'valuation', amount: 80000, note: 'Acordo cancelado', delta: 0 });
    expect(await testDb.transaction.count({ where: { debtId: debt.id, status: 'pending' } })).toBe(0);
    expect((await request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth)).status).toBe(422);
  });

  it('acordo com 1º vencimento no passado, conta cartão ou dívida quitada dá 422', async () => {
    const { user, checking, debt } = await debtScenario();
    expect((await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id, { firstDueDate: '2026-11-10' }))).status).toBe(422);
    const card = await createAccount(app, user, { type: 'credit_card', creditLimit: 100000, closingDay: 1, dueDay: 10, paymentAccountId: checking.id });
    expect((await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(card.id))).status).toBe(422);
    await request(app).post(`/api/v1/debts/${debt.id}/valuations`).set(user.auth).send({ amount: 0 });
    expect((await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id))).status).toBe(422);
  });

  it('lista: não quitadas primeiro, do maior saldo ao menor; outro usuário não vê', async () => {
    const { user } = await debtScenario();
    const small = await request(app).post('/api/v1/debts').set(user.auth).send({ name: 'Luz', creditor: 'Energia', kind: 'utility', originalAmount: 20000, since: '2026-10-01' });
    const done = await request(app).post('/api/v1/debts').set(user.auth).send({ name: 'Amigo', creditor: 'João', kind: 'person', originalAmount: 500000, since: '2026-10-01' });
    await request(app).post(`/api/v1/debts/${done.body.id}/valuations`).set(user.auth).send({ amount: 0 });
    const list = (await request(app).get('/api/v1/debts').set(user.auth)).body as { name: string }[];
    expect(list.map((d) => d.name)).toEqual(['Crediário', small.body.name, 'Amigo']);
    const other = await newUser();
    expect((await request(app).get('/api/v1/debts').set(other.auth)).body).toEqual([]);
    expect((await request(app).get(`/api/v1/debts/${small.body.id}`).set(other.auth)).status).toBe(404);
  });

  it('editar só o nome, o credor e o tipo; excluir apaga as pendentes e mantém os pagamentos sem vínculo (V10)', async () => {
    const { user, checking, debt } = await debtScenario();
    const edited = await request(app).patch(`/api/v1/debts/${debt.id}`).set(user.auth).send({ name: 'Sofá', kind: 'other' });
    expect(edited.body).toMatchObject({ name: 'Sofá', kind: 'other', creditor: 'Loja de Móveis' });
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    expect((await request(app).delete(`/api/v1/debts/${debt.id}`).set(user.auth)).status).toBe(204);
    const left = await testDb.transaction.findMany({ where: { description: { startsWith: 'Entrada do acordo' } } });
    expect(left).toHaveLength(1);
    expect(left[0]!.debtId).toBeNull();
    expect(await testDb.transaction.count({ where: { status: 'pending', description: { startsWith: 'Acordo' } } })).toBe(0);
    expect(await testDb.debtEvent.count()).toBe(0);
  });

  it('entra no total de dívidas do painel e na evolução do relatório (V11)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 30000, date: '2026-11-11', accountId: checking.id });
    expect((await request(app).get('/api/v1/dashboard/summary').set(user.auth)).body.debts).toEqual({ cards: 0, loans: 0, others: 100000, total: 100000 });
    const report = (await request(app).get('/api/v1/reports?from=2026-01&to=2026-11').set(user.auth)).body;
    const at = (m: string) => report.debts.find((d: { month: string }) => d.month === m);
    expect(at('2026-02')).toMatchObject({ others: 0 });
    expect(at('2026-03')).toMatchObject({ others: 100000, total: 100000 });
    expect(at('2026-11')).toMatchObject({ others: 100000 });
  });

  // ---------- Revisão final ----------

  it('pagamento já incluído numa atualização de valor não pode ser desmarcado nem pago de novo (contaria duas vezes)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 30000, date: '2026-11-11', accountId: checking.id });
    await request(app).post(`/api/v1/debts/${debt.id}/valuations`).set(user.auth).send({ amount: 105000 });
    const tx = await testDb.transaction.findFirst({ where: { debtId: debt.id } });
    expect((await request(app).post(`/api/v1/transactions/${tx!.id}/unpay`).set(user.auth)).status).toBe(422);
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body).toMatchObject({ balance: 105000 });
  });

  it('pagamento depois da última atualização pode ser desmarcado e pago de novo, mas não com data anterior a ela', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 30000, date: '2026-11-11', accountId: checking.id });
    const tx = await testDb.transaction.findFirst({ where: { debtId: debt.id } });
    expect((await request(app).post(`/api/v1/transactions/${tx!.id}/unpay`).set(user.auth)).status).toBe(200);
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body).toMatchObject({ balance: 130000, nextDue: null });
    expect((await request(app).post(`/api/v1/transactions/${tx!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-10' })).status).toBe(422);
    expect((await request(app).post(`/api/v1/transactions/${tx!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' })).status).toBe(200);
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body).toMatchObject({ balance: 100000 });
  });

  it('a entrada do acordo tem as travas das parcelas; parcela paga de acordo cancelado não pode ser desmarcada', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const entrada = await testDb.transaction.findFirst({ where: { debtId: debt.id, description: { startsWith: 'Entrada' } } });
    expect(entrada!.installmentNumber).toBe(0);
    expect((await request(app).delete(`/api/v1/transactions/${entrada!.id}`).set(user.auth)).status).toBe(422);
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    await request(app).post(`/api/v1/transactions/${first!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' });
    await request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth);
    expect((await request(app).post(`/api/v1/transactions/${first!.id}/unpay`).set(user.auth)).status).toBe(422);
  });

  it('acordo todo pago não trava mais: dá para atualizar o valor', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id, { installments: 1, installmentAmount: 20000 }));
    const only = await testDb.transaction.findFirst({ where: { debtId: debt.id, status: 'pending' } });
    await request(app).post(`/api/v1/transactions/${only!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' });
    expect((await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body.status).toBe('paid_off');
    const v = await request(app).post(`/api/v1/debts/${debt.id}/valuations`).set(user.auth).send({ amount: 5000, note: 'Faltou a taxa' });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ status: 'open', balance: 5000 });
  });

  it('dois pagamentos do saldo inteiro ao mesmo tempo: só um passa', async () => {
    const { user, checking, debt } = await debtScenario();
    const send = () => request(app).post(`/api/v1/debts/${debt.id}/payments`).set(user.auth).send({ amount: 130000, date: '2026-11-11', accountId: checking.id });
    const statuses = (await Promise.all([send(), send()])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 422]);
    expect(await testDb.transaction.count({ where: { debtId: debt.id } })).toBe(1);
  });

  it('cancelar o acordo duas vezes ao mesmo tempo: só um "Acordo cancelado"', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const cancel = () => request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth);
    const statuses = (await Promise.all([cancel(), cancel()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 422]);
    expect(await testDb.debtEvent.count({ where: { debtId: debt.id, note: 'Acordo cancelado' } })).toBe(1);
  });

  it('cancelar o acordo enquanto uma parcela é paga: o pagamento nunca se perde (CodeRabbit)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    const [pay, cancel] = await Promise.all([
      request(app).post(`/api/v1/transactions/${first!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' }),
      request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth),
    ]);
    expect(cancel.status).toBe(200);
    expect([200, 404]).toContain(pay.status);
    const after = (await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body;
    expect(after).toMatchObject({ status: 'open', agreement: null });
    // Pagou antes do cancelamento: a âncora já desconta os 20.000. Chegou depois: a parcela foi apagada (404).
    expect(after.balance).toBe(pay.status === 200 ? 60000 : 80000);
    expect(after.paid).toBe(pay.status === 200 ? 30000 : 10000);
  });

  it('pagamento que esperou a trava enquanto o acordo era cancelado dá 404, não 422 (E-002)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    // Segura a trava da dívida: o cancelamento entra na fila primeiro; o pagamento lê a parcela (ainda existe) e entra atrás.
    const [cancel, paid] = await raceBehindLock(
      (tx) => tx.$queryRaw`SELECT "id" FROM "debts" WHERE "id" = ${debt.id}::uuid FOR UPDATE`,
      [
        () => request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth),
        () => request(app).post(`/api/v1/transactions/${first!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' }),
      ],
    );
    expect(cancel!.status).toBe(200);
    expect(paid!.status, JSON.stringify(paid!.body)).toBe(404);
    const after = (await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body;
    expect(after).toMatchObject({ status: 'open', agreement: null, balance: 80000, paid: 10000 });
  });

  it('edição de parcela que esperou o cancelamento do acordo dá 404, não 500 (E-003)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    // Segura a linha da parcela: o cancelamento (já com a dívida travada) espera para apagá-la; a edição lê a
    // parcela (ainda existe) e entra atrás dele. Solta a linha: o cancelamento apaga e a edição chega depois.
    const [cancel, edited] = await raceBehindLock(
      (tx) => tx.$queryRaw`SELECT "id" FROM "transactions" WHERE "id" = ${first!.id}::uuid FOR UPDATE`,
      [
        () => request(app).delete(`/api/v1/debts/${debt.id}/agreement`).set(user.auth),
        () => request(app).patch(`/api/v1/transactions/${first!.id}`).set(user.auth).send({ description: 'Parcela renomeada' }),
      ],
    );
    expect(cancel!.status).toBe(200);
    expect(edited!.status, JSON.stringify(edited!.body)).toBe(404);
    expect(await testDb.transaction.findUnique({ where: { id: first!.id } })).toBeNull();
    const after = (await request(app).get(`/api/v1/debts/${debt.id}`).set(user.auth)).body;
    expect(after).toMatchObject({ status: 'open', agreement: null, balance: 80000, paid: 10000 });
  });

  it('pagamento que esperou a exclusão da dívida dá 404, não 500 (E-003)', async () => {
    const { user, checking, debt } = await debtScenario();
    await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    // Segura a dívida: a exclusão espera para apagá-la; o pagamento lê a parcela (ainda existe) e espera a trava atrás.
    const [removed, paid] = await raceBehindLock(
      (tx) => tx.$queryRaw`SELECT "id" FROM "debts" WHERE "id" = ${debt.id}::uuid FOR UPDATE`,
      [
        () => request(app).delete(`/api/v1/debts/${debt.id}`).set(user.auth),
        () => request(app).post(`/api/v1/transactions/${first!.id}/pay`).set(user.auth).send({ paidDate: '2026-11-11' }),
      ],
    );
    expect(removed!.status).toBe(204);
    expect(paid!.status, JSON.stringify(paid!.body)).toBe(404);
    expect(await testDb.debt.findUnique({ where: { id: debt.id } })).toBeNull();
  });

  it('editar uma parcela e excluir a dívida ao mesmo tempo nunca travam uma na outra (deadlock, CodeRabbit)', async () => {
    const { user, checking, debt } = await debtScenario();
    const agreementRes = await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send(agreementBody(checking.id));
    expect(agreementRes.status, JSON.stringify(agreementRes.body)).toBe(201);
    const first = await testDb.transaction.findFirst({ where: { debtId: debt.id, installmentNumber: 1 } });
    expect(first).not.toBeNull();

    // Duas travas externas, cada uma numa transação própria: uma na dívida, outra na parcela. Com a exclusão
    // pegando a trava da dívida antes da parcela (igual à edição), as duas só podem esperar uma a outra na MESMA
    // ordem (dívida, depois parcela) — nunca em ordens opostas, que é o que gera o deadlock do CodeRabbit.
    const holdLock = (query: (tx: Parameters<Parameters<typeof testDb.$transaction>[0]>[0]) => Promise<unknown>) => {
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      let resolvePid!: (pid: number) => void;
      const pid = new Promise<number>((r) => { resolvePid = r; });
      const done = testDb.$transaction(async (tx) => {
        await query(tx);
        resolvePid((await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid);
        await held;
      }, { timeout: 15_000 });
      return { pid, release, done };
    };

    const debtLock = holdLock((tx) => tx.$queryRaw`SELECT "id" FROM "debts" WHERE "id" = ${debt.id}::uuid FOR UPDATE`);
    const installmentLock = holdLock((tx) => tx.$queryRaw`SELECT "id" FROM "transactions" WHERE "id" = ${first!.id}::uuid FOR UPDATE`);
    const debtPid = await debtLock.pid;
    const installmentPid = await installmentLock.pid;

    // Promise.resolve dispara o supertest de verdade (ele só envia a requisição quando algo chama .then nele).
    const removed = Promise.resolve(request(app).delete(`/api/v1/debts/${debt.id}`).set(user.auth));
    const edited = Promise.resolve(
      request(app).patch(`/api/v1/transactions/${first!.id}`).set(user.auth).send({ description: 'Parcela renomeada' }),
    );
    const inFlight = [removed, edited];
    // As duas requisições em fila atrás de uma trava ou de outra (cada uma espera a que precisa primeiro).
    const untilBothQueued = async () => {
      for (let t = 0; t < 200; t++) {
        if ((await waitingBehind(debtPid)) + (await waitingBehind(installmentPid)) >= 2) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect((await waitingBehind(debtPid)) + (await waitingBehind(installmentPid))).toBeGreaterThanOrEqual(2);
    };
    try {
      await untilBothQueued();
      debtLock.release();
      await untilBothQueued(); // de novo as duas, agora disputando (ou esperando) a trava da parcela.
      installmentLock.release();
    } finally {
      // Falhou a espera: solta as duas travas e aguarda as requisições em voo, para não vazar conexão para o
      // próximo teste (um TRUNCATE do resetDb preso atrás de uma trava esquecida já deu deadlock aqui).
      debtLock.release();
      installmentLock.release();
      await Promise.allSettled([debtLock.done, installmentLock.done, ...inFlight]);
    }
    const [removedRes, editedRes] = await Promise.all([removed, edited]);
    const diag = () => `removed=${removedRes.status} ${JSON.stringify(removedRes.body)} | edited=${editedRes.status} ${JSON.stringify(editedRes.body)}`;
    expect(removedRes.status, diag()).not.toBe(500);
    expect(editedRes.status, diag()).not.toBe(500);
    expect(removedRes.status, diag()).toBe(204);
    expect([200, 404], diag()).toContain(editedRes.status);
    expect(await testDb.debt.findUnique({ where: { id: debt.id } })).toBeNull();
  });

  it('valores inválidos dão 400', async () => {
    const { user, debt } = await debtScenario();
    expect((await request(app).post('/api/v1/debts').set(user.auth).send({ name: '', creditor: 'x', kind: 'store', originalAmount: 1, since: '2026-01-01' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/debts/${debt.id}/agreement`).set(user.auth).send({ installments: 0, installmentAmount: 1, firstDueDate: '2026-12-01', accountId: debt.id })).status).toBe(400);
    expect((await request(app).post(`/api/v1/debts/${debt.id}/notes`).set(user.auth).send({ text: '' })).status).toBe(400);
  });
});
