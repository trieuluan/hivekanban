import { useQuery } from '@tanstack/react-query';
import { getDesktopBridge } from '@/shared/lib/platform';

export const hiveWorldKey = ['desktop-extension', 'hiveworld'] as const;

export function useHiveWorld(catalog = false) {
  const manager = getDesktopBridge()?.desktopExtensions;
  return useQuery({
    queryKey: hiveWorldKey,
    enabled: !!manager,
    queryFn: () => manager!.status(catalog),
    staleTime: Infinity,
    refetchOnMount: catalog ? 'always' : false,
    retry: false,
  });
}
