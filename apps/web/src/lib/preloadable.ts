import { createElement, lazy, useEffect, useState, type ComponentType } from 'react';

export type Preloadable<P extends object> = ComponentType<P> & { preload: () => Promise<unknown>; isLoaded: () => boolean };

/**
 * Um `lazy` que pode ser carregado antes de ser desenhado. Depois do `preload()`, desenha o componente na hora, sem
 * suspender: na hidratação do HTML estático (sub-projeto 18), uma parte que suspende fica "desidratada", e a primeira
 * atualização de estado (a conferência da sessão) faz o React jogar fora o HTML do servidor e desenhar do zero.
 */
export function preloadable<P extends object>(factory: () => Promise<{ default: ComponentType<P> }>): Preloadable<P> {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<{ default: ComponentType<P> }> | undefined;
  const load = () =>
    (loading ??= factory().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error: unknown) => {
        // Falhou (rede): a próxima carga tenta de novo, em vez de reaproveitar a promessa rejeitada.
        loading = undefined;
        throw error;
      },
    ));
  const Lazy = lazy(load);
  function Preloaded(props: P) {
    return loaded ? createElement(loaded, props) : createElement(Lazy, props);
  }
  return Object.assign(Preloaded, { preload: load, isLoaded: () => loaded !== undefined });
}

/**
 * Carrega o pedaço quando ele for necessário (`wanted`) e diz se já dá para desenhar. Quem espera por aqui mostra o próprio
 * esqueleto, sem `Suspense`: um fallback do Suspense só é trocado 300 ms depois de aparecer, mesmo com o pedaço já pronto
 * (sub-projeto 28). Se a carga falhar, também libera: o `lazy` tenta de novo e, se não der, o erro cai na rota.
 */
export function usePreloaded(page: Pick<Preloadable<object>, 'preload' | 'isLoaded'>, wanted: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    const settle = () => active && setSettled(true);
    page.preload().then(settle, settle);
    return () => {
      active = false;
    };
  }, [page, wanted]);
  return settled || page.isLoaded();
}

/**
 * Tenta `load` e, se falhar, de novo depois de cada espera de `delays` (em ms); rejeita com o último erro. `wake`, se
 * vier, pode encurtar a espera: recebe a função que tenta na hora e devolve a que desliga o que ela ligou. As esperas nunca
 * dependem dele (um evento que não chega não trava nada). Usado para carregar o pedaço da página pública antes de
 * hidratar o HTML estático (boot.tsx).
 */
export async function retrying<T>(load: () => Promise<T>, delays: number[], wake?: (now: () => void) => () => void): Promise<T> {
  for (const delay of delays) {
    try {
      return await load();
    } catch {
      await new Promise<void>((done) => {
        let stop = () => {};
        const timer = setTimeout(finish, delay);
        function finish() {
          clearTimeout(timer);
          stop();
          done();
        }
        if (wake) stop = wake(finish);
      });
    }
  }
  return load();
}
