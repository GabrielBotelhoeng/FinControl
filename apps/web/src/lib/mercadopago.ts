import { initMercadoPago } from '@mercadopago/sdk-react';

// Lida sozinha (e não pelo `checkEnv`): é opcional, e só ela entra no bundle (auditoria final).
const PUBLIC_KEY = import.meta.env.VITE_MP_PUBLIC_KEY as string | undefined;
let started = false;

export const mpPublicKey = (): string | null => (PUBLIC_KEY && PUBLIC_KEY.trim() !== '' ? PUBLIC_KEY.trim() : null);

/** Liga o SDK do Mercado Pago uma vez (pt-BR). Falso se a chave não existe. */
export function ensureMercadoPago(): boolean {
  const key = mpPublicKey();
  if (!key) return false;
  if (!started) {
    initMercadoPago(key, { locale: 'pt-BR' });
    started = true;
  }
  return true;
}
