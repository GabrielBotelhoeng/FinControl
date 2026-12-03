import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyMercadoPagoSignature } from './mercadopago-signature';

const SECRET = 'segredo-de-teste-123';
const NOW = new Date('2026-12-02T15:00:00Z');
const ts = String(Math.floor(NOW.getTime() / 1000));
const sign = (manifest: string) => createHmac('sha256', SECRET).update(manifest).digest('hex');

describe('x-signature do Mercado Pago (sub-projeto 25, M9)', () => {
  it('aceita o manifesto oficial id;request-id;ts', () => {
    const v1 = sign(`id:123456;request-id:req-1;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: '123456', secret: SECRET, now: NOW })).toBe(true);
  });

  it('id com letras entra em minúsculas (orders: ORD01...)', () => {
    const v1 = sign(`id:ord01abc;request-id:req-1;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts}, v1=${v1}`, xRequestId: 'req-1', dataId: 'ORD01ABC', secret: SECRET, now: NOW })).toBe(true);
  });

  it('omite do manifesto o que não veio', () => {
    const v1 = sign(`id:9;ts:${ts};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ts},v1=${v1}`, xRequestId: undefined, dataId: '9', secret: SECRET, now: NOW })).toBe(true);
  });

  it('recusa segredo errado, id trocado, cabeçalho faltando ou torto', () => {
    const v1 = sign(`id:123456;request-id:req-1;ts:${ts};`);
    const base = { xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: '123456', secret: SECRET, now: NOW };
    expect(verifyMercadoPagoSignature({ ...base, secret: 'outro-segredo-qualquer' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, dataId: '999' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: undefined })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: 'lixo' })).toBe(false);
    expect(verifyMercadoPagoSignature({ ...base, xSignature: `ts=${ts},v1=zz` })).toBe(false);
  });

  it('recusa aviso com mais de 5 minutos (repetição de um aviso antigo)', () => {
    const old = String(Number(ts) - 301);
    const v1 = sign(`id:1;request-id:r;ts:${old};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${old},v1=${v1}`, xRequestId: 'r', dataId: '1', secret: SECRET, now: NOW })).toBe(false);
  });

  it('aceita o ts em milissegundos (formato antigo da documentação)', () => {
    const ms = String(NOW.getTime());
    const v1 = sign(`id:1;request-id:r;ts:${ms};`);
    expect(verifyMercadoPagoSignature({ xSignature: `ts=${ms},v1=${v1}`, xRequestId: 'r', dataId: '1', secret: SECRET, now: NOW })).toBe(true);
  });
});
