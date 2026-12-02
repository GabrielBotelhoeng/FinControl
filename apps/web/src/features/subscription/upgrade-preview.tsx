import type { ProDataCountsDTO } from '@fincontrol/shared';
import { FileText, Gem, HandCoins, Landmark, Lock, Sparkles, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { IconTile } from '../../components/ui/icon-tile';
import { PALETTE } from '../../lib/palette';
import { useSubscription, type ProFeature } from './api';

type Copy = { name: string; icon: LucideIcon; tone: string; pitch: string; count: (c: ProDataCountsDTO) => string | null };

const KEPT = 'No Pro, está tudo lá.';

/** Textos da prévia (P7): o que o recurso faria com os dados da pessoa, só com contagens (P6). */
export const PRO_COPY: Record<ProFeature, Copy> = {
  netWorth: {
    name: 'Patrimônio',
    icon: Gem,
    tone: PALETTE.grape,
    pitch: 'Contas, bens e dívidas num número só, mês a mês, para ver se você está ficando mais rico.',
    count: ({ assets: n }) => (n === 0 ? null : n === 1 ? `Seu bem continua guardado. ${KEPT}` : `Seus ${n} bens continuam guardados. ${KEPT}`),
  },
  debts: {
    name: 'Dívidas',
    icon: HandCoins,
    tone: PALETTE.pink,
    pitch: 'Cada dívida com o saldo de hoje, os acordos e um plano de quitação que mostra a ordem e o tempo.',
    count: ({ debts: n }) => (n === 0 ? null : n === 1 ? `Sua dívida continua guardada. ${KEPT}` : `Suas ${n} dívidas continuam guardadas. ${KEPT}`),
  },
  loans: {
    name: 'Empréstimos',
    icon: Landmark,
    tone: PALETTE.indigo,
    pitch: 'A taxa real de cada empréstimo e financiamento, comparada com a dos bancos no Banco Central.',
    count: ({ loans: n }) =>
      n === 0 ? null : n === 1 ? `Seu empréstimo continua guardado. ${KEPT}` : `Seus ${n} empréstimos continuam guardados. ${KEPT}`,
  },
  assistant: {
    name: 'Assistente',
    icon: Sparkles,
    tone: PALETTE.lime,
    pitch: 'Pergunte em português sobre o seu dinheiro e lance gastos conversando.',
    count: ({ transactions: n }) =>
      n === 0 ? null : n === 1 ? 'O assistente lê o seu lançamento para responder.' : `O assistente lê os seus ${n} lançamentos para responder.`,
  },
  exports: {
    name: 'Exportar relatórios',
    icon: FileText,
    tone: PALETTE.teal,
    pitch: 'Relatório em PDF e planilha do Excel com as análises do período, prontos para guardar ou mandar.',
    count: ({ transactions: n }) =>
      n === 0
        ? null
        : n === 1
          ? 'Seu lançamento vira um relatório em PDF e uma planilha com as análises.'
          : `Seus ${n} lançamentos viram um relatório em PDF e uma planilha com as análises.`,
  },
};

/** "É do plano Pro" com a prévia e o "Fazer upgrade" (P7). `asDialog`: sem o título, que o diálogo já mostra. */
export function UpgradePreview({ feature, asDialog = false }: { feature: ProFeature; asDialog?: boolean }) {
  const { data } = useSubscription();
  const copy = PRO_COPY[feature];
  const count = data?.proData ? copy.count(data.proData) : null;
  return (
    <section aria-labelledby={asDialog ? undefined : 'pro-titulo'} className="mx-auto flex max-w-lg flex-col items-center gap-4 py-6 text-center">
      {!asDialog && (
        <>
          <IconTile icon={copy.icon} color={copy.tone} size="lg" />
          <h1 id="pro-titulo" className="font-display text-2xl font-bold tracking-[-0.02em]">
            {copy.name} é do plano Pro
          </h1>
        </>
      )}
      <p className="text-muted">{copy.pitch}</p>
      {count && <p className="rounded-[var(--radius-control)] bg-primary-soft px-4 py-3 text-sm font-semibold">{count}</p>}
      <Link
        to="/planos"
        className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-brand px-6 font-semibold text-brand-fg transition-transform active:scale-[0.98]"
      >
        <Lock aria-hidden className="h-4 w-4" strokeWidth={2} />
        Fazer upgrade
      </Link>
    </section>
  );
}
