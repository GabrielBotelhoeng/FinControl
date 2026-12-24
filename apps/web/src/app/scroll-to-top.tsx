import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * Tela nova começa no topo. Não é o `ScrollRestoration` do React Router porque ele também sobe quando só a query muda
 * (um filtro ou uma aba da mesma tela). Voltar e avançar (`POP`) ficam com o navegador, que guarda a posição de cada
 * entrada do histórico; as âncoras do site também chegam como `POP`.
 */
export function ScrollToTop() {
  const location = useLocation();
  const type = useNavigationType();
  const previous = useRef<typeof location | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = location;
    if (type === 'POP' || location.hash) return;
    // O mesmo endereço de novo também sobe: na conta nova, os planos aparecem na `/`, e o pagamento leva à própria `/`.
    const onlyQueryChanged = from !== null && from.pathname === location.pathname && from.search !== location.search;
    // `instant`: o site tem rolagem suave (index.css), e a tela nova apareceria rolando.
    if (!onlyQueryChanged) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [location, type]);
  return null;
}
