import type { PushConfigDTO } from '@fincontrol/shared';
import type { ApiClient } from '../../lib/api-client';

export const pushConfigQuery = (api: ApiClient) => ({ queryKey: ['push', 'config'], queryFn: () => api.get<PushConfigDTO>('/push/config'), staleTime: Infinity });
