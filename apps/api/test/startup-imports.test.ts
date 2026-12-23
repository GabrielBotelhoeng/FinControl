import { expect, it, vi } from 'vitest';

/**
 * E-014: a partida fria da função na Vercel carrega tudo o que a API importa no topo. Estes pacotes só servem a poucas
 * rotas (exportar relatório, mandar push, apagar login) e só podem carregar quando a rota precisar.
 */
const { loaded, track } = vi.hoisted(() => {
  const names: string[] = [];
  const spy = (name: string) => async (original: () => Promise<object>) => {
    names.push(name);
    return original();
  };
  return { loaded: names, track: spy };
});
vi.mock('exceljs', track('exceljs'));
vi.mock('pdf-lib', track('pdf-lib'));
vi.mock('web-push', track('web-push'));
vi.mock('@supabase/supabase-js', track('@supabase/supabase-js'));

it('ligar a API não carrega os pacotes de uso raro', async () => {
  await import('../src/index');
  expect(loaded).toEqual([]);
}, 30_000);
