import { Sparkles } from 'lucide-react';
import { Link } from 'react-router';

/** Faixa discreta do teste (sub-projeto 24). */
export function TrialBanner({ days }: { days: number }) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-banana-soft py-1.5 pl-3.5 pr-1.5 text-sm ring-1 ring-banana/60">
      <Sparkles aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span className="mr-auto whitespace-nowrap font-semibold">Teste do Pro: {days === 1 ? 'falta 1 dia' : `faltam ${days} dias`}</span>
      <Link to="/planos" className="whitespace-nowrap rounded-full px-3 py-1 font-semibold underline-offset-2 hover:underline">
        Ver planos
      </Link>
    </div>
  );
}
