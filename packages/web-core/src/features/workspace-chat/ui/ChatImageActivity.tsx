import { ImagePreviewError } from '@/shared/components/ImagePreviewError';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ToolStatus } from 'shared/types';
import { ChatToolSummary } from '@vibe/ui/components/ChatToolSummary';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';
import { activityUrl } from '@/shared/lib/imagePath';
import {
  type imageActivity,
  type imageDelivery,
} from '@/shared/lib/imageActivity';

export function ImageDeliveryEntry({
  delivery,
}: {
  delivery: ReturnType<typeof imageDelivery>;
}) {
  const { t } = useTranslation('common');
  if (!delivery)
    return (
      <div className="text-xs text-destructive">
        {t('conversation.viewImage.unavailable')}
      </div>
    );

  const { native, links, cli, ok } = delivery;
  return (
    <div className={ok ? 'text-xs text-low' : 'text-xs text-destructive'}>
      {[
        ok
          ? t('conversation.viewImage.sent', { cli })
          : t('conversation.viewImage.failed', { cli }),
        native > 0 && t('conversation.viewImage.native', { amount: native }),
        links > 0 && t('conversation.viewImage.links', { amount: links }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </div>
  );
}

/**
 * Open the original image in Workbench, keeping the timeline lazy.
 */
export function ViewImageEntry({
  kind,
  path,
  toolName,
  status,
  workspaceId,
  sessionId,
  executionProcessId,
}: {
  kind: NonNullable<ReturnType<typeof imageActivity>>['kind'];
  path: string;
  toolName: string;
  status: ToolStatus;
  workspaceId: string;
  sessionId: string | undefined;
  executionProcessId?: string;
}) {
  const { t } = useTranslation('common');
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const failed = kind === 'readFailed';
  const imageUrl = failed
    ? null
    : activityUrl(workspaceId, sessionId, path, executionProcessId);
  return (
    <div className="flex flex-col gap-2">
      <ChatToolSummary
        summary={t(`conversation.viewImage.${kind}`, {
          path: path.split(/[\\/]/).pop(),
        })}
        expanded
        status={status}
        toolName={toolName}
        actionType={kind === 'read' || failed ? 'file_read' : 'tool'}
      />
      {kind === 'read' && toolName === 'view_image' && (
        <div className="pl-7 text-xs text-low">
          {t('conversation.viewImage.readReceipt')}
        </div>
      )}
      {imageUrl && (
        <div className="flex flex-col gap-1.5 pl-7">
          {failedUrl === imageUrl ? (
            <div className="text-xs text-destructive">
              <ImagePreviewError src={imageUrl} />
              {' — '}
              <button
                type="button"
                className="underline"
                onClick={() => setFailedUrl(null)}
              >
                {t('conversation.viewImage.retry')}
              </button>
            </div>
          ) : (
            <>
              <a
                href={imageUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  openInWorkbench(workspaceId, {
                    type: 'image',
                    imageUrl,
                    title: path.split('/').pop() || path,
                    path,
                  });
                }}
                className="group relative inline-block max-w-fit overflow-hidden rounded-md border border-border"
              >
                <img
                  src={imageUrl}
                  loading="lazy"
                  decoding="async"
                  alt={path}
                  className="max-h-64 max-w-full object-contain"
                  onError={() => setFailedUrl(imageUrl)}
                />
              </a>
              <a
                href={imageUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  openInWorkbench(workspaceId, {
                    type: 'image',
                    imageUrl,
                    title: path.split('/').pop() || path,
                    path,
                  });
                }}
                className="text-xs text-low hover:text-normal hover:underline"
              >
                {t('conversation.viewImage.openImage')}
              </a>
            </>
          )}
        </div>
      )}
      {!imageUrl && !failed && (
        <div className="pl-7 text-xs text-destructive">
          {t('conversation.viewImage.unsafePath')}
        </div>
      )}
    </div>
  );
}
