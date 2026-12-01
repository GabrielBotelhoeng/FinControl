/**
 * Versão nova do app (sub-projeto 19). O service worker novo assume sozinho (`skipWaiting` + `clientsClaim`, A1), mas a
 * página aberta não recarrega: ela só avisa (A2), para não perder um formulário pela metade. Começa no main.tsx, antes de o
 * app montar, para não perder uma troca que aconteça durante o boot; o aviso em si é o `UpdateNotice` (app/update-notice).
 */

/** De quanto em quanto tempo a aba aberta confere se há um `sw.js` novo (A3). */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** A trava da recarga única quando o boot não carrega (A4). Fica no `sessionStorage`: vale só para esta aba. */
export const RELOAD_GUARD_KEY = 'fincontrol-recarga-versao';

let available = false;
// Separado de `available`: um pedaço antigo que falha depois de a pessoa fechar o aviso não o traz de volta; só uma
// versão nova de fato (a troca do controlador) traz.
let dismissed = false;
const listeners = new Set<() => void>();

function announce() {
  available = true;
  dismissed = false;
  for (const listener of listeners) listener();
}

/** Um pedaço que não carregou: avisa, exceto se a pessoa já fechou o aviso (o service worker não mudou desde então). */
function announceChunkFailure() {
  if (dismissed) return;
  available = true;
  for (const listener of listeners) listener();
}

/** Chama `listener` quando houver versão nova (na hora, se ela já foi vista). Devolve a função que cancela. */
export function onUpdateAvailable(listener: () => void): () => void {
  listeners.add(listener);
  if (available) listener();
  return () => {
    listeners.delete(listener);
  };
}

/** A pessoa dispensou o aviso: ele não volta ao remontar o app, só com a próxima versão nova. */
export function dismissUpdate() {
  available = false;
  dismissed = true;
}

export function resetUpdateStateForTests() {
  available = false;
  dismissed = false;
  listeners.clear();
}

/**
 * Liga o que percebe a versão nova: a troca do controlador (o SW novo assumiu), a procura ao voltar para a aba e a cada
 * 60 min (A3) e o `vite:preloadError`, que o Vite dispara quando um `import()` falha, como um pedaço antigo que sumiu da
 * Vercel depois do deploy (A4). Devolve a função que desliga tudo.
 */
export function watchForUpdates({
  container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
}: { container?: ServiceWorkerContainer } = {}): () => void {
  // O erro segue o caminho dele (a tela de erro das rotas); aqui só se mostra o aviso.
  const onPreloadError = () => announceChunkFailure();
  window.addEventListener('vite:preloadError', onPreloadError);
  if (!container) return () => window.removeEventListener('vite:preloadError', onPreloadError);

  // Versão nova = um worker que já existia foi substituído por outro. `known` é o worker atual: o controlador, se a página
  // abriu sob um; senão, o ativo do registro (recarga forçada, Shift+F5) ou nenhum (primeira instalação). Sem controlador,
  // ele só se sabe quando o `getRegistration()` responde, e as trocas que chegarem antes esperam essa resposta: a decisão
  // compara workers, não depende da ordem entre a resposta e o `controllerchange`. Se a resposta já trouxer o worker que
  // assumiu, não há aviso: ou é a primeira instalação, ou a página veio da rede (Shift+F5) e já roda esse código.
  let known: ServiceWorker | null | undefined = container.controller ?? undefined;
  const queued: ServiceWorker[] = [];
  const decide = (next: ServiceWorker) => {
    if (known && known !== next) announce();
    known = next;
  };
  if (known === undefined) {
    void container
      .getRegistration()
      .then(
        (registration) => registration?.active ?? null,
        () => null,
      )
      .then((active) => {
        if (known !== undefined) return;
        known = active;
        for (const next of queued.splice(0)) decide(next);
      });
  }
  const onControllerChange = () => {
    const next = container.controller;
    if (!next) return;
    if (known === undefined) queued.push(next);
    else decide(next);
  };
  const check = () => {
    container
      .getRegistration()
      .then((registration) => registration?.update())
      .catch(() => {
        // Sem conexão ou servidor fora: a próxima procura tenta de novo.
      });
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') check();
  };
  container.addEventListener('controllerchange', onControllerChange);
  document.addEventListener('visibilitychange', onVisibility);
  const timer = setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    container.removeEventListener('controllerchange', onControllerChange);
    document.removeEventListener('visibilitychange', onVisibility);
    clearInterval(timer);
  };
}

/**
 * O boot do app não carregou (A4): recarrega a página uma vez, porque ainda não há nada montado que se perca. A trava no
 * `sessionStorage` impede o laço se a falha continuar (servidor fora do ar); sem acesso a ele, não recarrega. Só a trava é
 * gravada: a sessão e os dados não são tocados (A5).
 */
export function reloadOnce(reload: () => void = () => window.location.reload()): boolean {
  try {
    if (sessionStorage.getItem(RELOAD_GUARD_KEY) !== null) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  reload();
  return true;
}

/** O app montou: a trava sai, e uma falha num deploy futuro pode recarregar de novo. */
export function clearReloadGuard() {
  try {
    sessionStorage.removeItem(RELOAD_GUARD_KEY);
  } catch {
    // Sem acesso ao armazenamento: não há trava para tirar.
  }
}
