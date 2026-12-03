import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Confere o `x-signature` dos avisos do Mercado Pago (sub-projeto 25, M9), como o `WebhookSignatureValidator` do SDK
 * oficial: manifesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (cada par omitido se não veio; `data.id` em
 * minúsculas), HMAC-SHA256 com a assinatura secreta, comparação em tempo constante e tolerância de 300 s no `ts`.
 */
export function verifyMercadoPagoSignature(input: {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  dataId: string | undefined;
  secret: string;
  now: Date;
  toleranceSeconds?: number;
}): boolean {
  if (!input.xSignature) return false;
  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of input.xSignature.split(',')) {
    const [key, ...rest] = part.split('=');
    const value = rest.join('=').trim();
    if (key?.trim() === 'ts') ts = value;
    else if (key?.trim() === 'v1') v1 = value;
  }
  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  // A documentação atual fala em segundos; uma versão antiga, em milissegundos. Os dois são aceitos.
  const tsSeconds = ts.length > 12 ? Number(ts) / 1000 : Number(ts);
  if (Math.abs(input.now.getTime() / 1000 - tsSeconds) > (input.toleranceSeconds ?? 300)) return false;
  let manifest = '';
  if (input.dataId) manifest += `id:${input.dataId.toLowerCase()};`;
  if (input.xRequestId) manifest += `request-id:${input.xRequestId};`;
  manifest += `ts:${ts};`;
  const expected = createHmac('sha256', input.secret).update(manifest).digest();
  const received = Buffer.from(v1, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
