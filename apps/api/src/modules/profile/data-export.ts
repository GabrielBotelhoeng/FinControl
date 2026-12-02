import type { Db } from '../../infra/prisma';

/** BigInt (centavos) vira número no JSON; os centavos do app cabem com folga em `Number`. */
const replacer = (_key: string, value: unknown) => (typeof value === 'bigint' ? Number(value) : value);

/** LGPD ("Baixar meus dados", sub-projeto 24): tudo o que é da conta, sem o que é de outras pessoas. */
export function createDataExporter(db: Db) {
  return {
    async export(userId: string): Promise<string> {
      const where = { userId };
      const [profile, accounts, categories, recurrences, transactions, loans, budgets, goals, goalContributions, debts, debtEvents, assets, assetValuations] =
        await Promise.all([
          db.profile.findUnique({ where: { id: userId }, select: { id: true, name: true, theme: true, createdAt: true } }),
          db.account.findMany({ where }),
          db.category.findMany({ where }),
          db.recurrence.findMany({ where }),
          db.transaction.findMany({ where, orderBy: { dueDate: 'asc' } }),
          db.loan.findMany({ where }),
          db.budget.findMany({ where }),
          db.goal.findMany({ where }),
          db.goalContribution.findMany({ where }),
          db.debt.findMany({ where }),
          db.debtEvent.findMany({ where }),
          db.asset.findMany({ where }),
          db.assetValuation.findMany({ where }),
        ]);
      return JSON.stringify(
        { profile, accounts, categories, recurrences, transactions, loans, budgets, goals, goalContributions, debts, debtEvents, assets, assetValuations },
        replacer,
        2,
      );
    },
  };
}

export type DataExporter = ReturnType<typeof createDataExporter>;
