import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAccountsRepository } from '../src/modules/accounts/accounts.repository';
import { createRecurrencesRepository, type RecurrencesRepository } from '../src/modules/recurrences/recurrences.repository';
import { createRecurrencesService } from '../src/modules/recurrences/recurrences.service';
import { createTransactionsRepository, type TransactionsRepository } from '../src/modules/transactions/transactions.repository';
import type { DbClient } from '../src/infra/prisma';
import { buildTestApp } from './helpers/app';
import { newUser, type TestUser } from './helpers/auth';
import { resetDb, testDb } from './helpers/db';
import { categoryId, createAccount, createTransaction } from './helpers/factories';

const { app } = buildTestApp();
const NOW = new Date('2026-11-09T12:00:00Z');

/** Para quem chama `pass()` até `open()`; `reached` avisa que alguém chegou ali. */
function gate() {
  let open!: () => void;
  let arrive!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  const reached = new Promise<void>((r) => (arrive = r));
  return { open, reached, pass: () => { arrive(); return opened; } };
}

type Pause = { beforeInsert?: () => Promise<void>; beforeSkip?: () => Promise<void> };

/** O serviço de verdade, sobre transações de verdade do Postgres, com uma parada no ponto da corrida. */
function pausedService(pause: Pause) {
  const repos = (db: DbClient): { repo: RecurrencesRepository; transactions: TransactionsRepository } => {
    const repo = createRecurrencesRepository(db);
    const transactions = createTransactionsRepository(db);
    return {
      repo: { ...repo, addSkip: async (id, date) => { await pause.beforeSkip?.(); await repo.addSkip(id, date); } },
      transactions: { ...transactions, insertMany: async (userId, rows) => { await pause.beforeInsert?.(); await transactions.insertMany(userId, rows); } },
    };
  };
  return createRecurrencesService({
    ...repos(testDb), validateRefs: async () => {}, clock: () => NOW,
    inTransaction: (fn) => testDb.$transaction((tx) => fn(repos(tx)), { timeout: 12_000 }),
  });
}

/** Espera a operação terminar ou ficar parada numa trava do banco: os dois casos em que ela já não avança sozinha. */
async function settledOrBlocked(op: Promise<unknown>): Promise<void> {
  let settled = false;
  op.then(() => (settled = true), () => (settled = true));
  for (let i = 0; i < 400 && !settled; i++) {
    const [row] = await testDb.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!settled) throw new Error('A operação não terminou nem parou numa trava.');
}

const dates = async (recurrenceId: string) =>
  (await testDb.transaction.findMany({ where: { recurrenceId }, orderBy: { dueDate: 'asc' } })).map((t) => t.dueDate.toISOString().slice(0, 10));

describe('materialização de recorrências ao mesmo tempo que uma exclusão ou um arquivamento (CodeRabbit PR #53)', () => {
  let user: TestUser;
  let recurrenceId: string;
  let octId: string;
  let accountId: string;

  const materializeByRead = (to: string) => request(app).get(`/api/v1/transactions?from=2026-09-01&to=${to}`).set(user.auth);
  const remove = (scope: string) => request(app).delete(`/api/v1/transactions/${octId}${scope}`).set(user.auth).then((r) => r.status);

  beforeEach(async () => {
    await resetDb();
    user = await newUser();
    const acc = await createAccount(app, user, { name: 'Corrente' });
    accountId = acc.id;
    const cat = await categoryId(app, user, 'Contas', 'expense');
    const first = await createTransaction(app, user, {
      type: 'expense', amount: 5000, description: 'Internet', accountId: acc.id, categoryId: cat, nature: 'fixed',
      dueDate: '2026-09-10', recurrence: { frequency: 'monthly' },
    });
    recurrenceId = first.recurrenceId as string;
    expect((await materializeByRead('2026-10-31')).status).toBe(200);
    octId = (await testDb.transaction.findFirstOrThrow({ where: { recurrenceId, dueDate: new Date('2026-10-10') } })).id;
  });

  it('excluir "só esta" no meio da materialização: a ocorrência apagada não volta', async () => {
    const g = gate();
    const reading = pausedService({ beforeInsert: g.pass }).materialize(user.id, '2026-12-31');
    await g.reached;
    const removing = remove('');
    await settledOrBlocked(removing);
    g.open();
    await reading;
    expect(await removing).toBe(204);
    expect(await dates(recurrenceId)).toEqual(['2026-09-10', '2026-11-10', '2026-12-10']);
  });

  it('excluir "esta e as próximas" no meio da materialização: a série encerrada não ganha meses novos', async () => {
    const g = gate();
    const reading = pausedService({ beforeInsert: g.pass }).materialize(user.id, '2026-12-31');
    await g.reached;
    const removing = remove('?scope=future');
    await settledOrBlocked(removing);
    g.open();
    await reading;
    expect(await removing).toBe(204);
    expect(await dates(recurrenceId)).toEqual(['2026-09-10']);
  });

  it('a materialização que chega com a exclusão ainda aberta espera por ela e respeita o pulo', async () => {
    const g = gate();
    const service = pausedService({ beforeSkip: g.pass });
    const oct = await createTransactionsRepository(testDb).findById(user.id, octId);
    const removing = service.removeSingle(user.id, oct!);
    await g.reached;
    const reading = materializeByRead('2026-12-31').then((r) => r.status);
    await settledOrBlocked(reading);
    g.open();
    await removing;
    expect(await reading).toBe(200);
    expect(await dates(recurrenceId)).toEqual(['2026-09-10', '2026-11-10', '2026-12-10']);
  });

  it('excluir "só esta" depois de a ocorrência paga mudar de série grava o pulo na série atual', async () => {
    const stale = await createTransactionsRepository(testDb).findById(user.id, octId);
    expect((await request(app).post(`/api/v1/transactions/${octId}/pay`).set(user.auth).send({ paidDate: '2026-10-10' })).status).toBe(200);
    expect((await request(app).patch(`/api/v1/transactions/${octId}?scope=future`).set(user.auth).send({ dueDate: '2026-10-12' })).status).toBe(200);
    const moved = await testDb.transaction.findUniqueOrThrow({ where: { id: octId } });
    expect(moved.recurrenceId).not.toBe(recurrenceId);

    await pausedService({}).removeSingle(user.id, stale!);
    expect((await materializeByRead('2026-12-31')).status).toBe(200);
    expect(await dates(moved.recurrenceId!)).toEqual(['2026-11-12', '2026-12-12']);
  });

  const archivedAt = async () => (await testDb.account.findUniqueOrThrow({ where: { id: accountId } })).archivedAt;

  it('arquivar a conta no meio da materialização espera a gravação: nada é criado em conta já arquivada', async () => {
    const g = gate();
    const reading = pausedService({ beforeInsert: g.pass }).materialize(user.id, '2026-12-31');
    await g.reached;
    const archiving = request(app).post(`/api/v1/accounts/${accountId}/archive`).set(user.auth).then((r) => r.status);
    await settledOrBlocked(archiving);
    const archivedBeforeInsert = await archivedAt();
    g.open();
    await reading;
    expect(await archiving).toBe(200);
    expect(archivedBeforeInsert).toBeNull();
    expect(await archivedAt()).not.toBeNull();
  });

  it('a materialização que chega com o arquivamento ainda aberto espera por ele e não cria nada na conta', async () => {
    const g = gate();
    const archiving = testDb.$transaction(async (tx) => {
      await createRecurrencesRepository(tx).lockUser(user.id);
      await createAccountsRepository(tx).setArchived(user.id, accountId, NOW);
      await g.pass();
    }, { timeout: 12_000 });
    await g.reached;
    const reading = materializeByRead('2026-12-31').then((r) => r.status);
    await settledOrBlocked(reading);
    g.open();
    await archiving;
    expect(await reading).toBe(200);
    expect(await dates(recurrenceId)).toEqual(['2026-09-10', '2026-10-10']);
  });

  it('com tudo já criado, a leitura não abre transação nem grava', async () => {
    const service = pausedService({ beforeInsert: () => Promise.reject(new Error('não deveria gravar')) });
    await service.materialize(user.id, '2026-10-31');
    expect(await dates(recurrenceId)).toEqual(['2026-09-10', '2026-10-10']);
  });
});
