import type { ReactNode } from 'react';
import { ListSkeleton } from '../../components/ui/states';
import { useSubscription, type ProFeature } from './api';
import { UpgradePreview } from './upgrade-preview';

/** Tela do Pro: no Essencial, a prévia (P7); carregando, o esqueleto (sem disparar um 402 à toa); com erro, a tela. */
export function ProOnly({ feature, children }: { feature: ProFeature; children: ReactNode }) {
  const subscription = useSubscription();
  if (subscription.isPending) return <ListSkeleton />;
  if (subscription.data?.plan === 'essential') return <UpgradePreview feature={feature} />;
  return <>{children}</>;
}
