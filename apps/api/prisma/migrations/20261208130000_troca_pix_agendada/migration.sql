-- Sub-projeto 25 (CodeRabbit PR #49): quando a troca agendada por uma renovação antecipada no Pix começa a valer (o fim
-- do período que já estava pago). Só acrescenta: nula em todas as linhas existentes.
ALTER TABLE "subscriptions" ADD COLUMN "pending_from" TIMESTAMPTZ;
