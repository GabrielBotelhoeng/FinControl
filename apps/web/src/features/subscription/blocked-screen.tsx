import { todayInSaoPaulo, type SubscriptionDTO } from '@fincontrol/shared';
import { Download, LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Logo } from '../../components/ui/logo';
import { useApi } from '../../lib/api-context';
import { useAuth } from '../auth/auth-context';
import { DeleteAccountDialog } from '../profile/delete-account-dialog';
import { saveFile } from '../reports/api';
import { StaleSubscriptionNotice } from './stale-notice';

/** "31/12": o dia em São Paulo, como o resto do app. */
export function formatDayMonth(iso: string): string {
  const [, month, day] = todayInSaoPaulo(new Date(iso)).split('-');
  return `${day}/${month}`;
}

/** Conta sem plano (P4, P5): o aviso de exclusão aparece aqui, dentro do app, com as três saídas. */
export function BlockedScreen({ subscription }: { subscription: SubscriptionDTO }) {
  const api = useApi();
  const { signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const days = subscription.daysUntilDelete ?? 0;

  async function downloadData() {
    setBusy(true);
    try {
      saveFile(await api.download('/me/export'), `fincontrol-meus-dados-${todayInSaoPaulo()}.json`);
      toast.success('Seus dados foram baixados.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível baixar agora.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-8 px-5 py-8 md:py-16">
      <Logo />
      <section aria-labelledby="bloqueio-titulo" className="grid gap-4 rounded-[var(--radius-card)] border border-border bg-surface p-6 shadow-panel md:p-8">
        <h1 id="bloqueio-titulo" className="font-display text-3xl font-bold tracking-[-0.02em]">
          Sua assinatura terminou
        </h1>
        <StaleSubscriptionNotice />
        {subscription.deleteAt && (
          <p className="text-muted">
            Seus dados ficam guardados até {formatDayMonth(subscription.deleteAt)} ({days === 1 ? 'falta 1 dia' : `faltam ${days} dias`}).
          </p>
        )}
        <p className="text-muted">Escolha um plano para continuar de onde parou. Depois dessa data, a conta e os dados são apagados.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link
            to="/planos"
            className="inline-flex h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-brand-fg transition-transform active:scale-[0.98] sm:col-span-2"
          >
            Escolher plano
          </Link>
          <Button variant="secondary" loading={busy} onClick={downloadData}>
            <Download aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Baixar meus dados
          </Button>
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Excluir minha conta
          </Button>
        </div>
      </section>
      <Button variant="ghost" className="self-center" onClick={() => void signOut()}>
        <LogOut aria-hidden className="h-4 w-4" strokeWidth={1.75} />
        Sair
      </Button>
      {confirmDelete && <DeleteAccountDialog onClose={() => setConfirmDelete(false)} />}
    </main>
  );
}
