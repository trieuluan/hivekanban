import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

export function ImagePreviewError({ src }: { src: string }) {
  const { t } = useTranslation('common');
  const [status, setStatus] = useState(0);
  useEffect(() => {
    setStatus(0);
    // <img> hides HTTP status. Only probe local failures, without a second body.
    if (!src.startsWith('/api/')) return;
    const controller = new AbortController();
    fetch(src, { method: 'HEAD', signal: controller.signal, cache: 'no-store' })
      .then((response) => {
        if (!controller.signal.aborted) setStatus(response.status);
      })
      .catch(() => {
        /* Offline or unmounted. */
      });
    return () => controller.abort();
  }, [src]);
  const message =
    status === 403 || status === 401
      ? t('conversation.viewImage.denied')
      : status === 404 || status === 410
        ? t('conversation.viewImage.missing')
        : status === 415 || status === 200
          ? t('conversation.viewImage.invalid')
          : t('conversation.viewImage.loadError');
  return (
    <span role="alert" className="text-xs text-destructive">
      {message}
    </span>
  );
}
