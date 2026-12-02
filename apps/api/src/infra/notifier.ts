/**
 * Avisos por e-mail da assinatura (sub-projeto 24, P5). Sem domínio próprio, os avisos aparecem só dentro do app; esta
 * porta fica pronta para o envio de e-mail quando o domínio existir.
 */
export interface Notifier {
  subscriptionExpired(input: { userId: string; deleteAt: Date }): Promise<void>;
}

export const silentNotifier: Notifier = {
  async subscriptionExpired() {},
};
