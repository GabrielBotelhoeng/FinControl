import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env';
import { DAY_MS } from '../src/domain/plans';
import type { Notifier } from '../src/infra/notifier';
import { buildTestApp, FIXED_NOW } from './helpers/app';
import { newUser } from './helpers/auth';
import { silentNotifier } from '../src/infra/notifier';
import { createLogger } from '../src/infra/logger';
import { createProfileRepository } from '../src/modules/profile/profile.repository';
import { createProfileService } from '../src/modules/profile/profile.service';
import { createProvisioner } from '../src/modules/profile/provisioning';
import { createSubscriptionsRepository } from '../src/modules/subscriptions/subscriptions.repository';
import { createSubscriptionsService } from '../src/modules/subscriptions/subscriptions.service';
import { fakeAuthAdmin } from './helpers/fakes';
import { resetDb, testDb } from './helpers/db';

const SECRET = process.env.CRON_SECRET!;
const notified: { userId: string; deleteAt: Date }[] = [];
const notifier: Notifier = { async subscriptionExpired(input) { notified.push(input); } };
/** Sem as credenciais do Mercado Pago, mesmo que o ambiente as tenha: a rotina nunca fala com o de verdade. */
const config = { ...loadConfig(), MP_ACCESS_TOKEN: undefined, MP_WEBHOOK_SECRET: undefined };
const on = buildTestApp({ config: { ...config, BILLING_ENFORCED: true }, notifier });
const off = buildTestApp({ config: { ...config, BILLING_ENFORCED: false } });
const ago = (days: number) => new Date(FIXED_NOW.getTime() - days * DAY_MS);
const ahead = (days: number) => new Date(FIXED_NOW.getTime() + days * DAY_MS);
const run = (app: typeof on.app) => request(app).get('/api/v1/internal/cron/subscriptions').set('Authorization', `Bearer ${SECRET}`);

async function account(data: object | null, opts: { isAnonymous?: boolean } = {}) {
  const user = await newUser({ isAnonymous: opts.isAnonymous, email: `cron-${crypto.randomUUID()}@fincontrol.dev` });
  await request(on.app).get('/api/v1/me').set(user.auth).expect(200);
  // Sub-projeto 25: a conta nova nasce aguardando pagamento; sem outro status, o teste do Pro (como no sub-projeto 24).
  if (data) await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'trial', ...data } });
  return user.id;
}

describe('rotina diária das assinaturas (critério 4)', () => {
  beforeEach(async () => {
    await resetDb();
    notified.length = 0;
  });

  it('expira quem terminou o teste ou o período, com a data do fim, e avisa pela porta; não toca no resto', async () => {
    const trialOver = await account({ trialEndsAt: ago(1) });
    const paidOver = await account({ status: 'active', plan: 'essential', billingCycle: 'monthly', currentPeriodEnd: ago(2) });
    const trialOk = await account({ trialEndsAt: ahead(1) });
    const launchTrial = await account({ trialEndsAt: null });
    const paidOk = await account({ status: 'active', plan: 'pro', billingCycle: 'yearly', currentPeriodEnd: ahead(10) });
    const courtesy = await account({ status: 'courtesy', trialEndsAt: null });

    expect((await run(on.app).expect(200)).body).toMatchObject({ enforced: true, expired: 2, deleted: 0 });
    const status = async (userId: string) => testDb.subscription.findUnique({ where: { userId } });
    expect(await status(trialOver)).toMatchObject({ status: 'expired', expiredAt: ago(1), plan: null });
    expect(await status(paidOver)).toMatchObject({ status: 'expired', expiredAt: ago(2), plan: null, billingCycle: null });
    expect(await status(trialOk)).toMatchObject({ status: 'trial' });
    expect(await status(launchTrial)).toMatchObject({ status: 'trial', trialEndsAt: null });
    expect(await status(paidOk)).toMatchObject({ status: 'active' });
    expect(await status(courtesy)).toMatchObject({ status: 'courtesy' });
    expect(notified.map((n) => n.userId).sort()).toEqual([trialOver, paidOver].sort());
    expect(notified.find((n) => n.userId === trialOver)?.deleteAt).toEqual(ahead(29));
  });

  it('apaga só contas expiradas há mais de 30 dias (29 fica, 31 sai), pela exclusão de conta de sempre', async () => {
    const day29 = await account({ status: 'expired', expiredAt: ago(29) });
    const day31 = await account({ status: 'expired', expiredAt: ago(31) });
    const demo = await account(null, { isAnonymous: true });

    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 1, failed: 0 });
    expect(await testDb.profile.findUnique({ where: { id: day29 } })).not.toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: day31 } })).toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: demo } })).not.toBeNull();
    expect(on.authAdmin.deleted).toContain(day31);
    expect(await testDb.deletedUser.findUnique({ where: { id: day31 } })).not.toBeNull();
  });

  it('uma exclusão que falha não para as outras', async () => {
    await account({ status: 'expired', expiredAt: ago(40) });
    await account({ status: 'expired', expiredAt: ago(35) });
    on.authAdmin.failNext = true;
    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 1, failed: 1 });
  });

  it('se o Auth falha, nada se perde: a próxima rotina encontra a conta de novo e apaga o login e os dados (LGPD, CodeRabbit PR #48)', async () => {
    const id = await account({ status: 'expired', expiredAt: ago(40) });
    on.authAdmin.failNext = true;
    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 0, failed: 1 });
    expect(on.authAdmin.deleted).not.toContain(id);

    // No dia seguinte: a espera de quem falhou (CodeRabbit PR #49) já passou.
    await testDb.deletedUser.update({ where: { id }, data: { claimedUntil: ago(1) } });
    expect((await run(on.app).expect(200)).body).toMatchObject({ deleted: 1, failed: 0 });
    expect(on.authAdmin.deleted).toContain(id);
    expect(await testDb.profile.findUnique({ where: { id } })).toBeNull();
    expect(await testDb.deletedUser.findUnique({ where: { id } })).not.toBeNull();
  });

  it('com a chave desligada, não faz nada', async () => {
    const id = await account({ status: 'expired', expiredAt: ago(60) });
    expect((await run(off.app).expect(200)).body).toEqual({ enforced: false, expired: 0, deleted: 0, failed: 0, strays: { canceled: 0, unknown: 0, failed: 0 } });
    expect(await testDb.profile.findUnique({ where: { id } })).not.toBeNull();
  });

  it('com a chave desligada, ainda termina as exclusões que pararam depois do Auth (CodeRabbit PR #49)', async () => {
    const pending = await account({ status: 'active', plan: 'pro', currentPeriodEnd: ahead(30) });
    await testDb.deletedUser.create({ data: { id: pending } });
    const old = await account({ status: 'expired', expiredAt: ago(60) });
    expect((await run(off.app).expect(200)).body).toEqual({ enforced: false, expired: 0, deleted: 1, failed: 0, strays: { canceled: 0, unknown: 0, failed: 0 } });
    expect(await testDb.profile.findUnique({ where: { id: pending } })).toBeNull();
    // Expirar e apagar por idade continuam atrás da chave.
    expect(await testDb.profile.findUnique({ where: { id: old } })).not.toBeNull();
  });

  it('exige o segredo do cron', async () => {
    expect((await request(on.app).get('/api/v1/internal/cron/subscriptions')).status).toBe(401);
    expect((await request(on.app).post('/api/v1/internal/cron/subscriptions').set('Authorization', 'Bearer errado')).status).toBe(401);
  });
});

describe('corrida entre a cortesia e a exclusão (CodeRabbit PR #48)', () => {
  beforeEach(resetDb);

  /** A rotina de verdade, com o repositório real; `afterSelect` roda entre a seleção das contas e a exclusão. */
  function routine(afterSelect: (ids: string[]) => Promise<void>) {
    const authAdmin = fakeAuthAdmin();
    const clock = () => FIXED_NOW;
    const profile = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock, courtesyEmails: [], enforced: true }), authAdmin,
    });
    const real = createSubscriptionsRepository(testDb);
    const repo = {
      ...real,
      async expiredBefore(cutoff: Date, limit: number) {
        const ids = await real.expiredBefore(cutoff, limit);
        await afterSelect(ids);
        return ids;
      },
    };
    const service = createSubscriptionsService({
      repo, profile, notifier: silentNotifier, clock, enforced: true, courtesyEmails: [], logger: createLogger('silent'),
    });
    return { service, authAdmin, real };
  }

  it('a conta vira cortesia entre a seleção e a exclusão: não é apagada e o Auth nem é chamado', async () => {
    const id = await account({ status: 'expired', expiredAt: ago(40) });
    const { service, authAdmin, real } = routine(async (ids) => {
      expect(ids).toEqual([id]);
      await real.setCourtesy(id, 'expired');
    });
    expect(await service.runDaily()).toMatchObject({ deleted: 0, failed: 0 });
    expect(authAdmin.deleted).toEqual([]);
    expect(await testDb.profile.findUnique({ where: { id } })).not.toBeNull();
    expect(await testDb.subscription.findUnique({ where: { userId: id } })).toMatchObject({ status: 'courtesy' });
  });

  it('a cortesia só é gravada se o estado ainda for o que foi lido', async () => {
    const id = await account({ status: 'expired', expiredAt: ago(40) });
    const real = createSubscriptionsRepository(testDb);
    await real.setCourtesy(id, 'trial');
    expect(await testDb.subscription.findUnique({ where: { userId: id } })).toMatchObject({ status: 'expired' });
  });
});

describe('exclusão em três passos e fila que não trava (CodeRabbit PR #48, 3ª rodada)', () => {
  beforeEach(resetDb);

  type Overrides = { failDataOnce?: boolean; failAuthFor?: Set<string>; deleteBatch?: number };

  /** A rotina real, com falhas injetadas: nos dados (passo C) uma vez, ou no Auth para certas contas, sempre. */
  function routineWith(o: Overrides = {}) {
    const deletedInAuth: string[] = [];
    const authAdmin = {
      deleted: deletedInAuth,
      async deleteUser(userId: string) {
        if (o.failAuthFor?.has(userId)) throw new Error('Supabase Auth indisponível');
        deletedInAuth.push(userId);
      },
    };
    const realProfileRepo = createProfileRepository(testDb);
    let failData = o.failDataOnce ?? false;
    const profileRepo = {
      ...realProfileRepo,
      async delete(userId: string, remember?: boolean) {
        if (failData) {
          failData = false;
          throw new Error('banco indisponível no meio da exclusão');
        }
        return realProfileRepo.delete(userId, remember);
      },
    };
    const clock = () => FIXED_NOW;
    const profile = createProfileService({ repo: profileRepo, provisioner: createProvisioner(testDb, { clock, courtesyEmails: [], enforced: true }), authAdmin });
    const real = createSubscriptionsRepository(testDb);
    const service = createSubscriptionsService({
      repo: real, profile, notifier: silentNotifier, clock, enforced: true, courtesyEmails: [], logger: createLogger('silent'),
      ...(o.deleteBatch ? { deleteBatch: o.deleteBatch } : {}),
    });
    return { service, authAdmin, real, profile };
  }

  async function expiredUser() {
    const user = await newUser({ email: `tres-passos-${crypto.randomUUID()}@fincontrol.dev` });
    await request(on.app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'expired', expiredAt: ago(40) } });
    return user;
  }

  it('os dados falham depois do Auth: a conta fica lembrada, o token dela dá 401, não vira cortesia, e a rodada seguinte termina', async () => {
    const user = await expiredUser();
    const first = routineWith({ failDataOnce: true });
    expect(await first.service.runDaily()).toMatchObject({ deleted: 0, failed: 1 });
    expect(first.authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.deletedUser.findUnique({ where: { id: user.id } })).not.toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).not.toBeNull();

    // Lembrada: nenhuma requisição passa, nem a da assinatura (que é onde a cortesia seria gravada).
    expect((await request(on.app).get('/api/v1/me/subscription').set(user.auth)).status).toBe(401);
    expect((await request(on.app).get('/api/v1/accounts').set(user.auth)).status).toBe(401);
    expect(await first.real.setCourtesy(user.id, 'expired')).toBe(false);
    expect(await testDb.subscription.findUnique({ where: { userId: user.id } })).toMatchObject({ status: 'expired' });

    // No dia seguinte: a espera de quem falhou (CodeRabbit PR #49) já passou.
    await testDb.deletedUser.update({ where: { id: user.id }, data: { claimedUntil: ago(1) } });
    const second = routineWith();
    expect(await second.service.runDaily()).toMatchObject({ deleted: 1, failed: 0 });
    expect(second.authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('DELETE /me com os dados falhando depois do Auth: a conta fica lembrada e a rotina termina, até a cortesia (CodeRabbit PR #49)', async () => {
    const user = await newUser({ email: `cortesia-${crypto.randomUUID()}@fincontrol.dev` });
    await request(on.app).get('/api/v1/me').set(user.auth).expect(200);
    await testDb.subscription.update({ where: { userId: user.id }, data: { status: 'courtesy' } });
    const first = routineWith({ failDataOnce: true });
    // Passou do Auth: o pedido está aceito e em andamento (202 na rota), não um erro (CodeRabbit PR #49).
    expect(await first.profile.deleteAccount(user.id)).toBe('pending');
    expect(first.authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.deletedUser.findUnique({ where: { id: user.id } })).not.toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).not.toBeNull();

    const second = routineWith();
    expect(await second.service.runDaily()).toMatchObject({ deleted: 1, failed: 0 });
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('a rotina não assume uma exclusão em andamento pelo DELETE /me; a pessoa termina a dela (CodeRabbit PR #49)', async () => {
    const user = await newUser({ email: `andamento-${crypto.randomUUID()}@fincontrol.dev` });
    await request(on.app).get('/api/v1/me').set(user.auth).expect(200);
    const cron = routineWith();
    const authAdmin = fakeAuthAdmin();
    let during: unknown = null;
    const manual = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin,
      beforeDelete: async () => {
        during = await cron.service.runDaily();
        return false;
      },
    });
    await manual.deleteAccount(user.id);
    expect(during).toMatchObject({ deleted: 0, failed: 0 });
    expect(cron.authAdmin.deleted).toEqual([]);
    expect(authAdmin.deleted).toEqual([user.id]);
    expect(await testDb.profile.findUnique({ where: { id: user.id } })).toBeNull();
  });

  it('DELETE que herda a marca de uma exclusão anterior e recebe recusa clara do Auth: 503 e a marca fica para a rotina terminar (CodeRabbit PR #49, 3ª rodada)', async () => {
    const id = await account({ status: 'courtesy' });
    // A exclusão anterior apagou o Auth, parou nos dados e soltou a posse (espera zero).
    await testDb.deletedUser.create({ data: { id, claimId: crypto.randomUUID(), claimedUntil: null, attempts: 1, lastAttemptAt: ago(0) } });
    const authAdmin = fakeAuthAdmin();
    authAdmin.refuseNext = true;
    const profile = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin,
    });
    await expect(profile.deleteAccount(id)).rejects.toMatchObject({ status: 503 });
    expect(await testDb.deletedUser.findUnique({ where: { id } })).toMatchObject({ claimedUntil: null, attempts: 2 });
    const cron = routineWith();
    expect(await cron.service.runDaily()).toMatchObject({ deleted: 1 });
    expect(await testDb.profile.findUnique({ where: { id } })).toBeNull();
  });

  it('DELETE novo com recusa clara do Auth (ex.: 401) desfaz a marca que ele mesmo criou', async () => {
    const id = await account({ status: 'courtesy' });
    const authAdmin = fakeAuthAdmin();
    authAdmin.refuseNext = true;
    const profile = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin,
    });
    await expect(profile.deleteAccount(id)).rejects.toMatchObject({ status: 503 });
    expect(await testDb.deletedUser.findUnique({ where: { id } })).toBeNull();
  });

  it('DELETE novo com resultado desconhecido no Auth (timeout, rede, 5xx): a marca fica, sem dono, e a rotina retoma (CodeRabbit PR #49, 4ª rodada)', async () => {
    const id = await account({ status: 'courtesy' });
    const authAdmin = fakeAuthAdmin();
    authAdmin.failNext = true;
    const profile = createProfileService({
      repo: createProfileRepository(testDb), provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin,
    });
    expect(await profile.deleteAccount(id)).toBe('pending');
    expect(await testDb.deletedUser.findUnique({ where: { id } })).toMatchObject({ claimedUntil: null });
    const cron = routineWith();
    expect(await cron.service.runDaily()).toMatchObject({ deleted: 1 });
    expect(await testDb.profile.findUnique({ where: { id } })).toBeNull();
  });

  it('Auth com resultado desconhecido e o dropClaim falhando: continua "em andamento" e a marca fica (CodeRabbit PR #49, 6ª rodada)', async () => {
    const id = await account({ status: 'courtesy' });
    const authAdmin = fakeAuthAdmin();
    authAdmin.failNext = true;
    const real = createProfileRepository(testDb);
    const repo = { ...real, dropClaim: async () => Promise.reject(new Error('banco caiu ao soltar a posse')) };
    const profile = createProfileService({
      repo, provisioner: createProvisioner(testDb, { clock: () => FIXED_NOW, courtesyEmails: [], enforced: true }), authAdmin,
    });
    expect(await profile.deleteAccount(id)).toBe('pending');
    expect(await testDb.deletedUser.findUnique({ where: { id } })).not.toBeNull();
  });

  it('só o dono da tentativa desfaz a marca; posse vencida pode ser assumida (CodeRabbit PR #49)', async () => {
    const id = await account({ status: 'courtesy' });
    const repo = createProfileRepository(testDb);
    const first = (await repo.claimDeletion(id, async () => true))?.claimId;
    expect(first).toEqual(expect.any(String));
    expect(await repo.claimDeletion(id, async () => true)).toBeNull();
    await repo.releaseClaim(id, crypto.randomUUID());
    expect(await testDb.deletedUser.findUnique({ where: { id } })).not.toBeNull();
    await testDb.deletedUser.update({ where: { id }, data: { claimedUntil: ago(1) } });
    const second = (await repo.claimDeletion(id, async () => true))?.claimId;
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(first);
    await repo.releaseClaim(id, first!);
    expect(await testDb.deletedUser.findUnique({ where: { id } })).not.toBeNull();
    await repo.releaseClaim(id, second!);
    expect(await testDb.deletedUser.findUnique({ where: { id } })).toBeNull();
  });

  it('exclusão pendente que falha vai para o fim da fila e a próxima rodada tenta outra (CodeRabbit PR #49)', async () => {
    const a = await account({ status: 'courtesy' });
    const b = await account({ status: 'courtesy' });
    await testDb.deletedUser.create({ data: { id: a, deletedAt: ago(3), lastAttemptAt: ago(3) } });
    await testDb.deletedUser.create({ data: { id: b, deletedAt: ago(2), lastAttemptAt: ago(2) } });
    const run1 = routineWith({ failAuthFor: new Set([a]), deleteBatch: 1 });
    expect(await run1.service.runDaily()).toMatchObject({ deleted: 0, failed: 1 });
    const run2 = routineWith({ failAuthFor: new Set([a]), deleteBatch: 1 });
    expect(await run2.service.runDaily()).toMatchObject({ deleted: 1, failed: 0 });
    expect(run2.authAdmin.deleted).toEqual([b]);
    expect(await testDb.deletedUser.findUnique({ where: { id: a } })).toMatchObject({ attempts: 1, deletedAt: ago(3) });
  });

  it('um orçamento de exclusões por rodada: as pendentes gastam o lote antes das expiradas (CodeRabbit PR #49)', async () => {
    const pending = await account({ status: 'courtesy' });
    await testDb.deletedUser.create({ data: { id: pending } });
    const old = (await expiredUser()).id;
    const run1 = routineWith({ deleteBatch: 1 });
    expect(await run1.service.runDaily()).toMatchObject({ deleted: 1 });
    expect(run1.authAdmin.deleted).toEqual([pending]);
    expect(await testDb.profile.findUnique({ where: { id: old } })).not.toBeNull();
  });

  it('pendentes que falham sempre não tomam todas as vagas: as expiradas têm a metade delas (CodeRabbit PR #49, 3ª rodada)', async () => {
    const a = await account({ status: 'courtesy' });
    const b = await account({ status: 'courtesy' });
    await testDb.deletedUser.createMany({ data: [{ id: a }, { id: b }] });
    const old = (await expiredUser()).id;
    const run1 = routineWith({ failAuthFor: new Set([a, b]), deleteBatch: 2 });
    expect(await run1.service.runDaily()).toMatchObject({ deleted: 1, failed: 1 });
    expect(run1.authAdmin.deleted).toEqual([old]);
    expect(await testDb.profile.findUnique({ where: { id: old } })).toBeNull();
  });

  it('contas que falham sempre vão para o fim da fila: a que ficou de fora do lote é processada na rodada seguinte', async () => {
    const a = await expiredUser();
    const b = await expiredUser();
    const c = await expiredUser();
    const failing = new Set([a.id, b.id]);

    const run1 = routineWith({ failAuthFor: failing, deleteBatch: 2 });
    expect(await run1.service.runDaily()).toMatchObject({ deleted: 0, failed: 2 });
    expect(await testDb.profile.findUnique({ where: { id: c.id } })).not.toBeNull();

    const run2 = routineWith({ failAuthFor: failing, deleteBatch: 2 });
    expect(await run2.service.runDaily()).toMatchObject({ deleted: 1 });
    expect(run2.authAdmin.deleted).toEqual([c.id]);
    expect(await testDb.profile.findUnique({ where: { id: c.id } })).toBeNull();
  });
});

describe('rotina diária, sub-projeto 25', () => {
  beforeEach(resetDb);

  it('apaga a conta aguardando pagamento 30 dias depois de criada (M5), e não a de 29 dias', async () => {
    const old = await account({ status: 'incomplete', createdAt: ago(31) });
    const young = await account({ status: 'incomplete', createdAt: ago(29) });
    expect((await testDb.subscription.findUnique({ where: { userId: old } }))?.status).toBe('incomplete');
    const res = await run(on.app).expect(200);
    expect(res.body).toMatchObject({ deleted: 1 });
    expect(await testDb.profile.findUnique({ where: { id: old } })).toBeNull();
    expect(await testDb.profile.findUnique({ where: { id: young } })).not.toBeNull();
  });

  it('tolerância de cobrança: cartão em vigor só expira 3 dias depois do fim; cancelado expira no fim', async () => {
    const base = { status: 'active' as const, plan: 'pro' as const, billingCycle: 'monthly' as const, currentPeriodEnd: ago(2), paymentMethod: 'card' as const };
    const live = await account({ ...base, providerRef: 'pre_1' });
    const gone = await account({ ...base, providerRef: 'pre_2', canceledAt: ago(2) });
    await run(on.app).expect(200);
    expect(await testDb.subscription.findUnique({ where: { userId: live } })).toMatchObject({ status: 'active' });
    expect(await testDb.subscription.findUnique({ where: { userId: gone } })).toMatchObject({ status: 'expired', expiredAt: ago(2) });
    await testDb.subscription.update({ where: { userId: live }, data: { currentPeriodEnd: ago(3) } });
    await run(on.app).expect(200);
    expect(await testDb.subscription.findUnique({ where: { userId: live } })).toMatchObject({ status: 'expired', expiredAt: FIXED_NOW });
  });

  it('renovação que trava a linha antes da expiração: a expiração relê a própria linha e não derruba a renovada (CodeRabbit PR #49)', async () => {
    const id = await account({ status: 'active', plan: 'pro', billingCycle: 'monthly', currentPeriodEnd: ago(1), paymentMethod: 'pix', providerRef: 'ORD1' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const holding = new Promise<void>((r) => { locked = r; });
    const renewal = testDb.$transaction(async (tx) => {
      await tx.subscription.update({ where: { userId: id }, data: { currentPeriodEnd: ahead(365) } });
      locked();
      await gate;
    }, { timeout: 20_000 });
    await holding;
    // O Prisma só dispara a consulta no `then`: o Promise.resolve a manda já, enquanto a renovação segura a linha.
    const expiring = Promise.resolve(createSubscriptionsRepository(testDb).expireDue(FIXED_NOW));
    try {
      // Espera a expiração ficar de fato parada na trava da linha (com prazo), em vez de um tempo fixo.
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [blocked] = await testDb.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query ILIKE '%UPDATE "subscriptions"%expired%'`;
        if (blocked && blocked.n > 0) break;
        if (Date.now() > deadline) throw new Error('a expiração não chegou a esperar a trava da renovação');
        await new Promise((r) => setImmediate(r));
      }
    } finally {
      release();
    }
    await renewal;
    expect(await expiring).toEqual([]);
    expect(await testDb.subscription.findUnique({ where: { userId: id } })).toMatchObject({ status: 'active', plan: 'pro', currentPeriodEnd: ahead(365) });
  });
});
