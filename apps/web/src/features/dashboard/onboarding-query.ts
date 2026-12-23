import type { OnboardingDTO } from '@fincontrol/shared';
import type { ApiClient } from '../../lib/api-client';

/** Onde fica guardado que esta conta ocultou os primeiros passos neste navegador. */
export const onboardingHiddenKey = (userId: string | undefined) => `fincontrol:primeiros-passos-ocultos:${userId ?? 'sem-sessao'}`;

// G3: ocultar é só uma conveniência deste navegador; sem armazenamento, o quadro volta na próxima visita.
export function readHidden(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export const onboardingQuery = (api: ApiClient) => ({ queryKey: ['onboarding'], queryFn: () => api.get<OnboardingDTO>('/onboarding') });
