import { endOfMonth, monthOf, todayInSaoPaulo, type CategoryType } from '@fincontrol/shared';
import { buildDemoData, type DemoAccountKey } from '../../domain/demo-data';
import { ForbiddenError } from '../../http/errors';
import type { AuthAdmin, AuthUser } from '../../infra/auth-admin';
import type { Logger } from '../../infra/logger';
import type { AuthClaims } from '../../infra/token-verifier';
import type { AccountsRepository } from '../accounts/accounts.repository';
import type { CategoriesRepository } from '../categories/categories.repository';
import type { ProfileService } from '../profile/profile.service';
import type { RecurrencesRepository } from '../recurrences/recurrences.repository';
import type { RecurrencesService } from '../recurrences/recurrences.service';
import type { TransactionsRepository } from '../transactions/transactions.repository';
import type { DemoRepository } from './demo.repository';

const DEMO_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_BATCH = 500;
/** Logins anônimos sem perfil apagados por rodada (SP29): cada um faz duas chamadas ao Auth, em sequência. */
const ANONYMOUS_BATCH = 50;
const AUTH_PAGE = 200;
/** Teto da varredura (20 mil logins), para a rotina nunca rodar sem fim. */
const AUTH_MAX_PAGES = 100;

/** Tudo que o seed grava, ligado a uma única transação do banco. */
export type SeedScope = {
  repo: DemoRepository;
  accounts: AccountsRepository;
  recurrencesRepo: RecurrencesRepository;
  recurrences: RecurrencesService;
  transactions: TransactionsRepository;
};

export type DemoServiceDeps = {
  repo: DemoRepository;
  categories: CategoriesRepository;
  profile: ProfileService;
  authAdmin: AuthAdmin;
  logger: Logger;
  clock: () => Date;
  /** Roda `fn` numa transação: ou o seed inteiro fica gravado, ou nada fica. */
  inTransaction: <T>(fn: (scope: SeedScope) => Promise<T>) => Promise<T>;
};

export function createDemoService(deps: DemoServiceDeps) {
  /** Só anônimo, sem e-mail e criado antes do corte (data ilegível não passa). */
  const isStaleAnonymous = (u: AuthUser, cutoff: Date): boolean => u.isAnonymous && !u.hasEmail && u.createdAt.getTime() < cutoff.getTime();

  async function staleAnonymousIds(cutoff: Date): Promise<string[]> {
    const found: string[] = [];
    // A página é contada aqui: o `nextPage` do supabase-js só lê o primeiro dígito e voltaria da 10 para a 1.
    for (let page = 1; found.length < ANONYMOUS_BATCH; page += 1) {
      if (page > AUTH_MAX_PAGES) {
        deps.logger.error({ pages: AUTH_MAX_PAGES }, 'limpeza de logins anônimos: teto da varredura atingido');
        break;
      }
      const users = await deps.authAdmin.listUsers(page, AUTH_PAGE);
      if (users.length === 0) break;
      const ids = users.filter((u) => isStaleAnonymous(u, cutoff)).map((u) => u.id);
      if (ids.length === 0) continue;
      const withProfile = await deps.repo.idsWithProfile(ids);
      found.push(...ids.filter((id) => !withProfile.has(id)));
    }
    return found.slice(0, ANONYMOUS_BATCH);
  }

  /** SP29: logins anônimos que ficaram sem perfil, que a busca pelos perfis não acha. No log, só contagens. */
  async function cleanupAnonymous(cutoff: Date): Promise<{ anonymousDeleted: number; anonymousFailed: number }> {
    let ids: string[];
    try {
      ids = await staleAnonymousIds(cutoff);
    } catch {
      deps.logger.error({}, 'limpeza de logins anônimos: falha ao procurar os logins');
      return { anonymousDeleted: 0, anonymousFailed: 0 };
    }
    let anonymousDeleted = 0;
    let anonymousFailed = 0;
    for (const id of ids) {
      try {
        // Relê na hora: um visitante pode ter virado conta com e-mail desde a listagem. Sumiu (404) = já apagado.
        const user = await deps.authAdmin.getUser(id);
        if (user) {
          if (!isStaleAnonymous(user, cutoff)) continue;
          // Reconfere o perfil sob a trava e marca antes do Auth; se o visitante voltou, o login fica (CodeRabbit PR #52).
          if (!(await deps.profile.deleteLoginWithoutProfile(id))) continue;
        }
        anonymousDeleted += 1;
      } catch {
        anonymousFailed += 1;
      }
    }
    deps.logger.info({ anonymousDeleted, anonymousFailed }, 'limpeza de logins anônimos sem perfil');
    return { anonymousDeleted, anonymousFailed };
  }

  return {
    async seed(claims: AuthClaims): Promise<{ seeded: boolean }> {
      if (!claims.isAnonymous) throw new ForbiddenError('A demo está disponível apenas para visitantes sem cadastro.');
      const userId = claims.userId;
      if ((await deps.repo.countAccounts(userId)) > 0) return { seeded: false };
      // Leitura das categorias padrão fora da transação: elas já existem (criadas no provisionamento).
      const categories = await deps.categories.list(userId);

      // Atômico: quem recarrega no meio não vê dados pela metade, e uma falha não deixa a demo travada
      // (com contas gravadas, o guarda acima impediria gerar de novo).
      return deps.inTransaction(async (tx) => {
        // Sem o lock, seeds simultâneos (clique repetido, nova tentativa) passariam todos pela contagem.
        await tx.repo.lockSeed(userId);
        if ((await tx.repo.countAccounts(userId)) > 0) return { seeded: false };

        const today = todayInSaoPaulo(deps.clock());
        const plan = buildDemoData(today);

        const accountIds = new Map<DemoAccountKey, string>();
        const accountId = (key: DemoAccountKey): string => {
          const id = accountIds.get(key);
          if (!id) throw new Error(`Conta demo ausente: ${key}`);
          return id;
        };
        // `paymentAccountKey` (ex.: o cartão aponta para a conta corrente) só existe como chave abstrata no
        // plano; aqui é resolvido para o id real já gravado, na mesma ordem em que `plan.accounts` declara.
        for (const { key, paymentAccountKey, ...data } of plan.accounts) {
          const payload = { ...data, ...(paymentAccountKey ? { paymentAccountId: accountId(paymentAccountKey) } : {}) };
          accountIds.set(key, (await tx.accounts.create(userId, payload)).id);
        }

        const categoryId = (name: string, type: CategoryType): string => {
          const found = categories.find((c) => c.name === name && c.type === type);
          if (!found) throw new Error(`Categoria padrão ausente: ${name}`);
          return found.id;
        };

        // Sub-projeto 15 (U11): as subcategorias da demo, antes dos lançamentos que vão para elas.
        const subcategoryIds = new Map<string, string>();
        for (const s of plan.subcategories) {
          const parent = categories.find((c) => c.name === s.categoryName && c.type === 'expense' && c.parentId === null);
          if (!parent) throw new Error(`Categoria padrão ausente: ${s.categoryName}`);
          for (const [name, id] of await tx.repo.createSubcategories(userId, parent, s.names)) subcategoryIds.set(name, id);
        }

        for (const r of plan.recurrences) {
          await tx.recurrencesRepo.create(userId, {
            frequency: 'monthly', startDate: r.startDate, endDate: null, type: r.type, amount: r.amount, description: r.description,
            accountId: accountId(r.accountKey), destinationAccountId: null, categoryId: categoryId(r.categoryName, r.type), nature: 'fixed', tags: [],
          });
        }

        const loanIds = new Map<string, string>();
        for (const { key, accountKey, ...loan } of plan.loans) {
          loanIds.set(key, await tx.repo.createLoan(userId, { ...loan, accountId: accountId(accountKey) }));
        }

        await tx.transactions.insertMany(
          userId,
          plan.transactions.map((t) => ({
            type: t.type,
            amount: t.amount,
            description: t.description,
            accountId: accountId(t.accountKey),
            destinationAccountId: t.destinationAccountKey ? accountId(t.destinationAccountKey) : null,
            categoryId: t.subcategoryName ? subcategoryIds.get(t.subcategoryName)! : t.categoryName && t.type !== 'transfer' ? categoryId(t.categoryName, t.type) : null,
            nature: t.nature,
            status: t.status,
            dueDate: t.dueDate,
            paidDate: t.paidDate,
            recurrenceId: null,
            occurrenceDate: null,
            invoiceMonth: t.invoiceMonth,
            installmentNumber: t.installmentNumber,
            installmentTotal: t.installmentTotal,
            installmentGroupId: t.installmentGroupId,
            loanId: t.loanKey ? loanIds.get(t.loanKey)! : null,
            tags: t.tags ?? [],
          })),
        );

        for (const d of plan.debts) await tx.repo.createDebt(userId, d, accountId);
        for (const b of plan.budgets) await tx.repo.createBudget(userId, categoryId(b.categoryName, 'expense'), b.limit);
        for (const g of plan.goals) await tx.repo.createGoal(userId, g);
        for (const a of plan.assets) await tx.repo.createAsset(userId, a);

        await tx.recurrences.materialize(userId, endOfMonth(monthOf(today)));
        await tx.repo.markRecurringPaidBefore(userId, today, plan.overdueDescription);
        return { seeded: true };
      });
    },

    async cleanup(): Promise<{ deleted: number; anonymousDeleted: number; anonymousFailed: number }> {
      const cutoff = new Date(deps.clock().getTime() - DEMO_TTL_MS);
      const ids = await deps.repo.staleDemoProfileIds(cutoff, CLEANUP_BATCH);
      for (const id of ids) await deps.profile.deleteAccount(id, { remember: false });
      return { deleted: ids.length, ...(await cleanupAnonymous(cutoff)) };
    },
  };
}

export type DemoService = ReturnType<typeof createDemoService>;
