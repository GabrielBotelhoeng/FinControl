import type { GoTrueClient } from '@supabase/auth-js';
import { describe, expect, it, vi } from 'vitest';
import { createSupabaseGateway } from './gateway';

describe('createSupabaseGateway', () => {
  it('o cadastro por e-mail manda o link de confirmação de volta ao site onde a conta foi criada', async () => {
    const signUp = vi.fn().mockResolvedValue({ data: { session: null }, error: null });
    const gateway = createSupabaseGateway({ signUp } as unknown as GoTrueClient, 'sb-teste-auth-token');

    await expect(gateway.signUp('ana@exemplo.com', 'senha-segura', 'Ana')).resolves.toEqual({ needsConfirmation: true });

    expect(signUp).toHaveBeenCalledWith({
      email: 'ana@exemplo.com',
      password: 'senha-segura',
      options: { data: { full_name: 'Ana' }, emailRedirectTo: window.location.origin },
    });
  });
});
