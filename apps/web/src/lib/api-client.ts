export type FieldError = { path: string; message: string };

export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly fieldErrors: FieldError[];
  /** `code` do problem+json, ex.: `plan_required` e `subscription_expired` (sub-projeto 24). */
  readonly code: string | null;

  constructor(status: number, title: string, message: string, fieldErrors: FieldError[] = [], code: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.fieldErrors = fieldErrors;
    this.code = code;
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

export type ApiClient = {
  get<T>(path: string, query?: Query): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  /** 204 → `undefined`; com corpo (ex.: 202 do DELETE /me), o JSON. */
  del<T = void>(path: string): Promise<T>;
  /** Arquivo (PDF, CSV) com o token no cabeçalho, nunca na URL (spec do sub-projeto 4, R11). */
  download(path: string, query?: Query): Promise<Blob>;
};

type Options = {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  /** 401 com o token da sessão atual. O de um pedido antigo (outra conta, token já renovado) não conta. */
  onUnauthorized: (refusedToken: string | null) => void;
  /** 402 (sub-projeto 24): a assinatura mudou; quem usa o cliente busca o estado de novo. */
  onPaymentRequired?: () => void;
  fetchFn?: typeof fetch;
};

const NETWORK_MESSAGE = 'Não foi possível conectar ao servidor. Verifique sua internet.';

function buildUrl(baseUrl: string, path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return `${baseUrl}${path}${qs ? `?${qs}` : ''}`;
}

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { title?: string; detail?: string; errors?: FieldError[]; code?: unknown };
    return new ApiError(
      res.status,
      body.title ?? 'Erro',
      body.detail ?? body.title ?? 'Algo deu errado.',
      body.errors ?? [],
      typeof body.code === 'string' ? body.code : null,
    );
  } catch {
    return new ApiError(res.status, 'Erro', 'Algo deu errado. Tente novamente.');
  }
}

export function createApiClient({ baseUrl, getToken, onUnauthorized, onPaymentRequired, fetchFn = fetch }: Options): ApiClient {
  /** O token do pedido ainda é o da sessão? Se a sessão não pôde ser lida, não: ninguém sai por engano. */
  async function isCurrent(token: string | null): Promise<boolean> {
    try {
      return (await getToken()) === token;
    } catch {
      return false;
    }
  }

  async function send(method: string, path: string, body: unknown, query: Query | undefined, accept: string): Promise<Response> {
    const headers = new Headers({ Accept: accept });
    const token = await getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');

    let res: Response;
    try {
      res = await fetchFn(buildUrl(baseUrl, path, query), {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ApiError(0, 'Sem conexão', NETWORK_MESSAGE);
    }

    if (res.status === 401 && (await isCurrent(token))) onUnauthorized(token);
    if (res.status === 402) onPaymentRequired?.();
    if (!res.ok) throw await toApiError(res);
    return res;
  }

  async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const res = await send(method, path, body, query, 'application/json');
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  return {
    get: (path, query) => request('GET', path, undefined, query),
    post: (path, body) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    put: (path, body) => request('PUT', path, body),
    del: (path) => request('DELETE', path),
    download: async (path, query) => (await send('GET', path, undefined, query, '*/*')).blob(),
  };
}
