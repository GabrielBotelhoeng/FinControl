export type FieldError = { path: string; message: string };

export class AppError extends Error {
  readonly status: number;
  readonly title: string;
  readonly errors: FieldError[] | undefined;
  /** Membros extras do problem+json (RFC 9457), ex.: o `code` dos 402 (sub-projeto 24). */
  readonly extensions: Record<string, unknown> | undefined;

  constructor(status: number, title: string, detail?: string, errors?: FieldError[], extensions?: Record<string, unknown>) {
    super(detail ?? title);
    this.status = status;
    this.title = title;
    this.errors = errors;
    this.extensions = extensions;
  }
}

export class ValidationError extends AppError {
  constructor(errors: FieldError[]) {
    super(400, 'Dados inválidos', 'Um ou mais campos são inválidos.', errors);
  }
}

export class UnauthorizedError extends AppError {
  constructor() {
    super(401, 'Não autenticado', 'Faça login para continuar.');
  }
}

export class ForbiddenError extends AppError {
  constructor(detail: string) {
    super(403, 'Acesso negado', detail);
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(404, 'Não encontrado', `${resource} não encontrado(a).`);
  }
}

export class ConflictError extends AppError {
  /** `extensions` leva um `code` para a web reconhecer o caso (ex.: os 409 do upgrade, sub-projeto 26). */
  constructor(detail: string, extensions?: Record<string, unknown>) {
    super(409, 'Conflito', detail, undefined, extensions);
  }
}

/** Sub-projeto 24: falta plano (`plan_required`) ou a assinatura terminou (`subscription_expired`). */
export class PaymentRequiredError extends AppError {
  constructor(detail: string, extensions: Record<string, unknown>) {
    super(402, 'Assinatura necessária', detail, undefined, extensions);
  }
}

export class UnprocessableError extends AppError {
  constructor(detail: string) {
    super(422, 'Regra de negócio violada', detail);
  }
}

/** Sub-projeto 25: o Mercado Pago não respondeu ou não está configurado. */
export class ServiceUnavailableError extends AppError {
  constructor(detail: string) {
    super(503, 'Serviço indisponível', detail);
  }
}
