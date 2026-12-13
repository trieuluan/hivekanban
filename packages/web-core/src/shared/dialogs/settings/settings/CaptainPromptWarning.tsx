import { useTranslation } from 'react-i18next';
import { captainConflicts } from './captainConflicts';

export function CaptainPromptWarning({ text }: { text: string }) {
  const { t } = useTranslation('settings', { keyPrefix: 'settings.captain' });
  const matches = captainConflicts(text);
  if (!matches.length) return null;
  return (
    <aside
      role="status"
      className="rounded-lg border border-brand/40 bg-brand/5 p-3 text-xs text-normal"
    >
      <strong className="block text-brand">{t('overlap')}</strong>
      <p className="my-1">{matches.map((key) => t(key)).join(' · ')}</p>
      <p className="text-low">{t('overlapHint')}</p>
    </aside>
  );
}
