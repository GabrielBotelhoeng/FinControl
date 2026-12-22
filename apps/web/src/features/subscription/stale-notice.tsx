import { Button } from '../../components/ui/button';
import { useSubscription } from './api';

/**
 * A última busca da assinatura falhou, e o que está na tela é o de antes. Depois de uma cobrança isso pode mostrar o plano
 * antigo e convidar a pagar de novo: o aviso diz para não repetir, e o botão só refaz a consulta (CodeRabbit, PR #53).
 */
export function StaleSubscriptionNotice() {
  const { isRefetchError, isFetching, refetch } = useSubscription();
  if (!isRefetchError) return null;
  return (
    <div role="alert" className="grid gap-3 rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm">
      <p className="font-semibold">
        Não foi possível atualizar a sua assinatura. Se você acabou de pagar ou de mudar algo, não repita: atualize primeiro.
      </p>
      <Button size="sm" variant="secondary" className="justify-self-start" loading={isFetching} onClick={() => void refetch()}>
        Atualizar assinatura
      </Button>
    </div>
  );
}
