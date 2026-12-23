import type { Logger } from './logger';

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushPayload = { title: string; body: string; url: string; tag: string };
/** `gone`: o serviço respondeu 404/410, a assinatura expirou e deve ser apagada (W3). */
export type PushResult = 'sent' | 'gone' | 'failed';
export type PushSender = (target: PushTarget, payload: PushPayload) => Promise<PushResult>;

export type VapidKeys = { publicKey: string; privateKey: string; subject: string };

/** Envio real pela biblioteca `web-push` (spec do sub-projeto 5, Parte B, W1). Nos testes, entra um falso. */
export function createWebPushSender(vapid: VapidKeys, logger: Pick<Logger, 'warn'>): PushSender {
  return async (target, payload) => {
    try {
      // Só carrega ao enviar, para não atrasar a partida da função (E-014). ESM só com exports nomeados (sem `default`).
      const { sendNotification } = await import('web-push');
      await sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify(payload),
        // 1 dia: um aviso de conta não vale nada depois disso. `urgency: normal` respeita o modo economia do celular.
        { vapidDetails: vapid, TTL: 24 * 60 * 60, urgency: 'normal', timeout: 10_000 },
      );
      return 'sent';
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return 'gone';
      // Só o status e o host: o caminho do endereço e as chaves identificam o aparelho e não vão para o log.
      logger.warn({ status: status ?? null, host: new URL(target.endpoint).host, message: (err as Error).message }, 'Web Push: envio falhou');
      return 'failed';
    }
  };
}
