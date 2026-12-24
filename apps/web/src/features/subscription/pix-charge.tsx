import { UPGRADE_HELD, type PaidPlan, type PixChargeDTO, type PixPaidDTO, type SubscriptionDTO } from '@fincontrol/shared';
import { useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api-client';
import { formatBRL } from '../../lib/format';
import { useAuth } from '../auth/auth-context';
import { MailLink } from '../legal/legal-layout';
import { SUBSCRIPTION_KEY, useSubscription } from './api';
import { APP_PLANS } from './app-plans';
import { usePix, useUpgradePix, type PixLock } from './billing-api';

const hourMinute = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
const timeInSaoPaulo = (iso: string) => hourMinute.format(new Date(iso));
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Depois do vencimento, ainda confere o resumo por 5 minutos (o aviso de um Pix pago no último minuto pode atrasar). */
const GRACE_MS = 5 * 60_000;

/** Pago e ainda sem o plano: quanto tempo a tela confere sozinha antes de pedir um toque. */
const PENDING_MS = 5 * 60_000;

const PAID_PENDING = 'Recebemos seu pagamento. O plano será liberado em instantes; não precisa pagar de novo.';

/** Dinheiro recebido sem o plano. `pending`: o aviso do Mercado Pago ainda aplica. `held`: ninguém aplica sozinho, o acerto é manual. */
type Settled = { status: 'pending'; attemptId: string } | { status: 'held'; detail: string };

type PixFlowProps<T> = {
  intro: ReactNode;
  /** A API pode responder `{ status }` em vez do QR: a order já está paga (`PixPaidDTO`). */
  request: UseMutationResult<PixChargeDTO | PixPaidDTO, Error, T>;
  input: T;
  /** Quando o pagamento desta order já foi aplicado, lido no resumo perguntado a cada 5 s. */
  isPaid: (sub: SubscriptionDTO, orderId: string) => boolean;
  paidMessage: string;
  onPaid: () => void;
  onLock?: PixLock;
  /** Conta nova ou bloqueada: o AppShell troca a tela inteira quando o plano chega, sem a pessoa ter saído dela. */
  fullScreen?: boolean;
};

/** O QR code vem da API; o estado só muda com o aviso do Mercado Pago, então a tela pergunta a cada 5 s. */
function PixFlow<T>({ intro, request, input, isPaid, paidMessage, onPaid, onLock, fullScreen = false }: PixFlowProps<T>) {
  const [charge, setCharge] = useState<PixChargeDTO | null>(null);
  // open: QR válido. grace: venceu, mas um Pix pago no último minuto ainda pode chegar, então segue conferindo.
  // expired: só "venceu", sem consultar mais.
  const [phase, setPhase] = useState<'open' | 'grace' | 'expired'>('open');
  const [settled, setSettled] = useState<Settled | null>(null);
  const [checking, setChecking] = useState(false);
  const polling = settled ? settled.status === 'pending' && checking : charge !== null && phase !== 'expired';
  const sub = useSubscription({ refetchInterval: polling ? 5_000 : false });
  const { currentUserId } = useAuth();
  const queryClient = useQueryClient();
  // A order esperada: a do `pending`, ou a do QR na tela.
  const awaited = settled ? (settled.status === 'pending' ? settled.attemptId : null) : (charge?.orderId ?? null);
  const paid = awaited !== null && sub.data !== undefined && isPaid(sub.data, awaited);

  const mounted = useRef(false);
  const finished = useRef(false);
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    toast.success(paidMessage);
    // Já desmontada, a pessoa está em outra tela: só o aviso. Na tela cheia, quem a desmontou foi o plano que chegou, e o
    // endereço ainda é o dos planos.
    if (mounted.current || fullScreen) onPaid();
  }, [paidMessage, onPaid, fullScreen]);

  // Na conta nova ou bloqueada, o AppShell troca de tela na mesma hora em que o plano chega, e desmonta esta antes do efeito
  // do `paid`: o aviso de pagamento recebido e a ida para o início saem na desmontagem.
  const onLeave = useRef(() => {});
  useEffect(() => {
    onLeave.current = () => {
      const data = queryClient.getQueryData<SubscriptionDTO>(SUBSCRIPTION_KEY);
      if (awaited !== null && data && isPaid(data, awaited)) finish();
    };
  }, [awaited, isPaid, finish, queryClient]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onLeave.current();
    };
  }, []);

  // Gerando também trava: a resposta pode ser um Pix já pago, e a API leva alguns segundos.
  const locked = request.isPending || settled !== null;
  useEffect(() => {
    onLock?.(locked);
    return () => onLock?.(false);
  }, [locked, onLock]);

  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setChecking(false), PENDING_MS);
    return () => clearTimeout(timer);
  }, [checking]);

  // O prazo é o da API (um QR reaproveitado vence antes dos 30 minutos de um novo).
  useEffect(() => {
    if (!charge) return;
    const now = Date.now();
    const expiresAt = new Date(charge.expiresAt).getTime();
    const next = (): 'open' | 'grace' | 'expired' => {
      const t = Date.now();
      return t < expiresAt ? 'open' : t < expiresAt + GRACE_MS ? 'grace' : 'expired';
    };
    setPhase(next());
    const timers = [expiresAt - now, expiresAt + GRACE_MS - now]
      // O setTimeout estoura acima de ~24,8 dias e dispararia na hora; um prazo tão longo nem precisa de aviso.
      .filter((ms) => ms > 0 && ms <= MAX_TIMEOUT_MS)
      .map((ms) => setTimeout(() => setPhase(next()), ms));
    return () => timers.forEach(clearTimeout);
  }, [charge]);

  // `mutateAsync`, e não os callbacks do `mutate`: eles não rodam se a tela desmontar antes da resposta.
  const generate = async () => {
    const userId = currentUserId();
    try {
      const result = await request.mutateAsync(input);
      // A conta mudou no meio: nada disto é da pessoa de agora.
      if (currentUserId() !== userId) return;
      if (!('status' in result)) {
        setPhase('open');
        setCharge(result);
      } else if (result.status === 'approved') finish();
      else if (result.status === 'held') settle(result);
      else settle({ status: 'pending', attemptId: result.attemptId });
    } catch (err) {
      if (currentUserId() !== userId) return;
      // Diferença paga que não vira Pro sozinha: fica o aviso, sem outro QR.
      if (err instanceof ApiError && err.code === UPGRADE_HELD) settle({ status: 'held', detail: err.message });
      else toast.error(err instanceof Error ? err.message : 'Não foi possível gerar o Pix agora.');
    }
  };

  function settle(next: Settled) {
    if (!mounted.current) toast.warning(next.status === 'held' ? next.detail : PAID_PENDING);
    setSettled(next);
    setChecking(next.status === 'pending');
  }

  useEffect(() => {
    if (paid) finish();
  }, [paid, finish]);

  if (settled?.status === 'held') {
    return (
      <p role="alert" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
        {settled.detail}
      </p>
    );
  }

  if (settled) {
    return (
      <div className="grid gap-3">
        <p role="status" className="rounded-[var(--radius-control)] bg-banana-soft px-4 py-3 text-sm font-semibold">
          {checking ? PAID_PENDING : 'Recebemos seu pagamento, mas o plano ainda não foi liberado. Não precisa pagar de novo.'}
        </p>
        {!checking && (
          <>
            {/* Só relê a assinatura: pedir o Pix de novo, com este já aplicado, criaria a cobrança de uma renovação. */}
            <Button
              className="justify-self-start"
              onClick={() => {
                setChecking(true);
                void sub.refetch();
              }}
            >
              Conferir de novo
            </Button>
            <p className="text-sm text-muted">
              Se demorar, escreva para <MailLink />.
            </p>
          </>
        )}
      </div>
    );
  }

  if (!charge) {
    return (
      <div className="grid gap-3">
        <p className="text-sm text-muted">{intro}</p>
        <Button disabled={sub.isRefetchError} loading={request.isPending} onClick={() => void generate()}>
          Gerar QR code do Pix
        </Button>
      </div>
    );
  }

  if (phase !== 'open' && !paid) {
    return (
      <div className="grid justify-items-center gap-3 text-center">
        <p role="status" className="text-sm font-semibold">
          {phase === 'grace' ? 'Este código venceu. Se você já pagou, ainda estamos conferindo.' : 'Este código venceu.'}
        </p>
        <Button disabled={sub.isRefetchError} loading={request.isPending} onClick={() => void generate()}>
          Gerar outro
        </Button>
      </div>
    );
  }

  return (
    <div className="grid justify-items-center gap-4 text-center">
      <img alt="QR code do Pix" src={`data:image/png;base64,${charge.qrCodeBase64}`} className="h-56 w-56 rounded-[var(--radius-control)] bg-white p-2" />
      <label className="grid w-full gap-1 text-left text-sm font-medium">
        Pix copia e cola
        <div className="flex gap-2">
          <input readOnly value={charge.qrCode} className="min-w-0 flex-1 truncate rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2 text-xs" />
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(charge.qrCode).then(
                () => toast.success('Código copiado.'),
                () => toast.error('Não foi possível copiar.'),
              )
            }
          >
            <Copy aria-hidden className="h-4 w-4" strokeWidth={1.75} />
            Copiar
          </Button>
        </div>
      </label>
      <p role="status" className="text-sm font-semibold">
        Esperando o pagamento… O código vale até {timeInSaoPaulo(charge.expiresAt)}.
      </p>
    </div>
  );
}

// Confirmado pela order deste QR (a API só a expõe depois de aprovada e aplicada), não pelo plano: na renovação
// antecipada para outro plano, o plano pago só troca no fim do período, e o ano já pago tem outra order.
const orderApplied = (sub: SubscriptionDTO, orderId: string) => sub.billing?.paidPixOrderId === orderId;

/** M4: Pix do anual. */
export function PixCharge({ plan, onPaid, onLock, fullScreen }: { plan: PaidPlan; onPaid: () => void; onLock?: PixLock; fullScreen?: boolean }) {
  const pix = usePix();
  const price = APP_PLANS.find((p) => p.id === plan)!.yearlyCents;
  return (
    <PixFlow
      intro={`Pagamento único de ${formatBRL(price)} por um ano. O Pix não renova sozinho: avisamos 7 dias antes do fim.`}
      request={pix}
      input={plan}
      isPaid={orderApplied}
      paidMessage="Pagamento recebido. Bem-vindo ao FinControl!"
      onPaid={onPaid}
      onLock={onLock}
      fullScreen={fullScreen}
    />
  );
}

// Antes de pagar a diferença a conta é Essencial, e só vira Pro com este pagamento (U3 e U4).
const nowPro = (sub: SubscriptionDTO) => sub.plan === 'pro';

/** Sub-projeto 26 (U2): Pix da diferença do upgrade do Essencial anual para o Pro anual. */
export function UpgradePixCharge({ amountCents, onPaid, onLock }: { amountCents: number; onPaid: () => void; onLock?: PixLock }) {
  const pix = useUpgradePix();
  return (
    <PixFlow
      intro={`Pagamento único de ${formatBRL(amountCents)}. O Pro é liberado assim que o Pix for aprovado.`}
      request={pix}
      input={undefined}
      isPaid={nowPro}
      paidMessage="Pagamento recebido. O Pro já está liberado."
      onPaid={onPaid}
      onLock={onLock}
    />
  );
}
