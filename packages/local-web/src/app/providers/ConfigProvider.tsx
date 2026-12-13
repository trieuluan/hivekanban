import { ReactNode, useCallback, useEffect } from 'react';
import { configApi } from '@/shared/lib/api';
import i18n, { updateLanguageFromConfig } from '@/i18n/config';
import { useUserSystemController } from '@/shared/hooks/useUserSystemController';
import { UserSystemContext } from '@/shared/hooks/useUserSystem';

interface UserSystemProviderProps {
  children: ReactNode;
}

export function UserSystemProvider({ children }: UserSystemProviderProps) {
  const loadConfig = useCallback(() => configApi.getConfig(null), []);
  const saveConfig = useCallback(
    (config: Parameters<typeof configApi.saveConfig>[0]) =>
      configApi.saveConfig(config, null),
    []
  );

  const { value } = useUserSystemController({
    queryKey: ['user-system', 'local'],
    load: loadConfig,
    save: saveConfig,
  });

  // Sync language with i18n when config changes
  useEffect(() => {
    if (value.config?.language) {
      updateLanguageFromConfig(value.config.language);
      if (value.config.language === 'BROWSER') {
        const sync = () => {
          const locale = i18n.resolvedLanguage;
          if (locale === 'en' || locale === 'vi') {
            void fetch('/api/captain-policy/ui-language', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(locale),
            }).catch(() => {
              /* Resync after reconnect. */
            });
          }
        };
        sync();
        i18n.on('languageChanged', sync);
        window.addEventListener('online', sync);
        return () => {
          i18n.off('languageChanged', sync);
          window.removeEventListener('online', sync);
        };
      }
    }
  }, [value.config?.language]);

  return (
    <UserSystemContext.Provider value={value}>
      {children}
    </UserSystemContext.Provider>
  );
}
