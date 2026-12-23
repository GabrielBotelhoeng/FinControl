import type { YearMonth } from '@fincontrol/shared';

/** O mês pedido na URL (`?mes=AAAA-MM`), ou `fallback` se ele faltar, não for um mês ou passar de `max`. */
export function monthParam(params: URLSearchParams, fallback: YearMonth, max?: YearMonth): YearMonth {
  const asked = params.get('mes');
  return asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && (!max || asked <= max) ? asked : fallback;
}
