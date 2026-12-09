import { QrCode } from 'lucide-react';
import { Link } from 'react-router';
import { formatDayMonth } from './blocked-screen';

/** M4: o Pix anual não renova sozinho; 7 dias antes do fim, a faixa chama para pagar o próximo ano. */
export function PixRenewalBanner({ endsAt }: { endsAt: string }) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-banana-soft py-1.5 pl-3.5 pr-1.5 text-sm ring-1 ring-banana/60">
      <QrCode aria-hidden className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span className="mr-auto font-semibold">Seu plano anual vence em {formatDayMonth(endsAt)}</span>
      <Link to="/planos" className="whitespace-nowrap rounded-full px-3 py-1 font-semibold underline-offset-2 hover:underline">
        Pagar no Pix
      </Link>
    </div>
  );
}
