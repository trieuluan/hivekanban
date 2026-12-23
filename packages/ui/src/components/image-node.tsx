import { parseArtifactImage } from './ReadOnlyLinkPlugin';
import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NodeKey, SerializedLexicalNode, Spread, $getNodeByKey } from 'lexical';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { Download, File, HelpCircle, Loader2, X } from 'lucide-react';
import { isImageAttachment } from '../lib/is-image-attachment';
import {
  useWorkspaceId,
  useSessionId,
  useLocalAttachments,
  type LocalAttachmentMetadata,
} from './WorkspaceContext';
import {
  createDecoratorNode,
  type DecoratorNodeConfig,
} from './create-decorator-node';

interface ImageMetadataLike {
  exists: boolean;
  file_name?: string | null;
  size_bytes?: bigint | null;
  format?: string | null;
  proxy_url?: string | null;
}

export interface OpenImagePreviewOptions {
  imageUrl: string;
  preferLightbox?: boolean;
  altText: string;
  fileName?: string;
  format?: string;
  sizeBytes?: bigint | null;
}

export interface CreateImageNodeOptions {
  openImagePreview: (options: OpenImagePreviewOptions) => void;
}

export interface ImageData {
  src: string;
  altText: string;
}

export type SerializedImageNode = Spread<
  {
    src: string;
    altText: string;
  },
  SerializedLexicalNode
>;

function truncatePath(path: string, maxLength = 24): string {
  const filename = path.split(/[\\/]/).pop() || 'attachment';
  if (filename.length <= maxLength) return filename;
  return filename.slice(0, maxLength - 3) + '...';
}

function formatFileSize(bytes: bigint | number | null | undefined): string {
  if (!bytes) return '';
  const num = Number(bytes);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

async function downloadBlobUrl(url: string, filename: string): Promise<void> {
  const response = await fetch(url, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
  });

  if (!response.ok) {
    throw new Error('Failed to download attachment');
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);

  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function toMetadataFromLocalImage(
  localImage: LocalAttachmentMetadata | undefined
): ImageMetadataLike | null {
  if (!localImage) return null;

  return {
    exists: true,
    file_name: localImage.file_name,
    size_bytes: BigInt(localImage.size_bytes),
    format: localImage.format,
    proxy_url: localImage.proxy_url,
  };
}

function useImageMetadata(
  workspaceId: string | undefined,
  sessionId: string | undefined,
  src: string,
  localAttachments: LocalAttachmentMetadata[]
) {
  const isVibeImage = src.startsWith('.vibe-attachments/');

  const localImage = useMemo(
    () => localAttachments.find((attachment) => attachment.path === src),
    [localAttachments, src]
  );

  const localImageMetadata = useMemo(
    () => toMetadataFromLocalImage(localImage),
    [localImage]
  );

  const shouldFetch = isVibeImage && !!workspaceId && !localImage;

  const query = useQuery({
    queryKey: ['image-metadata', workspaceId, sessionId, src],
    queryFn: async (): Promise<ImageMetadataLike | null> => {
      if (!workspaceId || !sessionId) return null;

      const response = await fetch(
        `/api/workspaces/${workspaceId}/attachments/metadata?path=${encodeURIComponent(src)}&session_id=${sessionId}`
      );
      const payload = await response.json();
      return payload.data as ImageMetadataLike | null;
    },
    enabled: shouldFetch && !!sessionId,
    staleTime: Infinity,
  });

  return {
    data: localImageMetadata ?? query.data,
    isLoading: localImage ? false : query.isLoading,
  };
}

function ArtifactImage({
  imageUrl,
  fileName,
  altText,
  openImagePreview,
}: Required<
  Pick<OpenImagePreviewOptions, 'imageUrl' | 'fileName' | 'altText'>
> &
  CreateImageNodeOptions) {
  const { t } = useTranslation('common');
  const [failed, setFailed] = useState(false);
  const label = altText || fileName;
  return (
    <span
      data-artifact-image=""
      className="relative inline-flex max-w-full flex-col overflow-hidden rounded-lg border border-border bg-panel align-bottom"
    >
      <button
        type="button"
        className="flex cursor-zoom-in justify-center focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-brand"
        aria-label={t('kanban.previewFile') + ' ' + label}
        onClick={(event) => {
          event.stopPropagation();
          openImagePreview({
            imageUrl,
            fileName,
            altText: label,
            preferLightbox: true,
          });
        }}
      >
        {failed ? (
          <span className="p-3 text-sm text-low">{fileName}</span>
        ) : (
          <img
            src={imageUrl}
            alt={label}
            loading="lazy"
            draggable={false}
            className="block h-auto max-h-80 max-w-full object-contain"
            onError={() => setFailed(true)}
          />
        )}
      </button>
      <span className="flex min-w-0 items-center gap-2 border-t border-border px-2 py-1 text-xs text-normal">
        <span className="min-w-0 flex-1 truncate" title={fileName}>
          {label}
        </span>
        <a
          href={imageUrl}
          download={fileName}
          className="rounded p-1.5 hover:bg-secondary hover:text-high"
          aria-label={t('kanban.downloadAttachment') + ' ' + fileName}
          title={t('kanban.downloadAttachment')}
          onClick={(event) => event.stopPropagation()}
        >
          <Download className="h-4 w-4" />
        </a>
      </span>
    </span>
  );
}

export function createImageNode(options: CreateImageNodeOptions) {
  function ImageComponent({
    data,
    nodeKey,
    onDoubleClickEdit,
  }: {
    data: ImageData;
    nodeKey: NodeKey;
    onDoubleClickEdit: (event: React.MouseEvent) => void;
  }): JSX.Element {
    const { t } = useTranslation('common');
    const { src, altText } = data;
    const workspaceId = useWorkspaceId();
    const sessionId = useSessionId();
    const localAttachments = useLocalAttachments();
    const [editor] = useLexicalComposerContext();

    const isVibeImage = src.startsWith('.vibe-attachments/');
    const isDirectAttachmentUrl = src.startsWith('/api/attachments/');

    const localAttachment = useMemo(
      () => localAttachments.find((attachment) => attachment.path === src),
      [localAttachments, src]
    );

    const { data: metadata, isLoading: loading } = useImageMetadata(
      workspaceId,
      sessionId,
      src,
      localAttachments
    );
    const workspaceDisplayName =
      metadata?.file_name || localAttachment?.file_name || altText || src;
    const isWorkspaceImage =
      isVibeImage &&
      isImageAttachment(src, workspaceDisplayName, localAttachment?.mime_type);
    const isImage = isWorkspaceImage || isDirectAttachmentUrl;

    const handleClick = useCallback(
      (event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const imageUrl = isDirectAttachmentUrl ? src : metadata?.proxy_url;
        if (!imageUrl) return;
        if (isImage) {
          options.openImagePreview({
            imageUrl,
            altText: truncatePath(workspaceDisplayName),
            fileName: truncatePath(workspaceDisplayName, Infinity),
            format: metadata?.format ?? undefined,
            sizeBytes: metadata?.size_bytes,
          });
        } else {
          window.open(imageUrl, '_blank', 'noopener,noreferrer');
        }
      },
      [isDirectAttachmentUrl, metadata, isImage, workspaceDisplayName, src]
    );

    const handleDownload = useCallback(
      (event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();

        const downloadUrl = isDirectAttachmentUrl ? src : metadata?.proxy_url;
        if (!downloadUrl) return;

        downloadBlobUrl(
          downloadUrl,
          truncatePath(workspaceDisplayName, Infinity)
        ).catch((error) => {
          console.error('Failed to download attachment:', error);
        });
      },
      [isDirectAttachmentUrl, metadata, workspaceDisplayName, src]
    );

    const handleDelete = useCallback(
      (event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();

        if (!editor.isEditable()) return;

        editor.update(() => {
          const node = $getNodeByKey(nodeKey);
          if (node) {
            node.remove();
          }
        });
      },
      [editor, nodeKey]
    );

    const artifact = !editor.isEditable() && parseArtifactImage(src);
    if (artifact) {
      return (
        <ArtifactImage
          key={artifact.imageUrl}
          {...artifact}
          altText={altText}
          openImagePreview={options.openImagePreview}
        />
      );
    }

    if (isImage) {
      const imageUrl = isDirectAttachmentUrl ? src : metadata?.proxy_url;
      const displayName = truncatePath(workspaceDisplayName);
      return (
        <span className="ship-img-thumb group/img relative mr-1.5 mb-1 inline-flex h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-panel align-bottom shadow-xs">
          <button
            type="button"
            onClick={handleClick}
            disabled={!imageUrl}
            title={displayName}
            aria-label={`${t('kanban.previewFile')}: ${displayName}`}
            className="flex h-full w-full items-center justify-center overflow-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-default"
          >
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={displayName}
                className="h-full w-full object-cover transition-transform duration-150 group-hover/img:scale-105"
                draggable={false}
              />
            ) : loading ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : (
              <HelpCircle className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
          {editor.isEditable() && (
            <button
              type="button"
              onClick={handleDelete}
              aria-label={t('kanban.removeImage')}
              title={t('kanban.removeImage')}
              className="absolute top-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-white opacity-85 shadow-sm transition-all hover:scale-105 hover:bg-error hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          )}
        </span>
      );
    }

    const displayName = truncatePath(workspaceDisplayName);
    const metadataLine = [
      metadata?.format?.toUpperCase(),
      formatFileSize(metadata?.size_bytes),
    ]
      .filter(Boolean)
      .join(' · ');
    const thumbnailContent = (
      <span className="w-10 h-10 flex items-center justify-center bg-muted rounded flex-shrink-0">
        {isVibeImage ? (
          <File className="w-5 h-5 text-muted-foreground" />
        ) : (
          <HelpCircle className="w-5 h-5 text-muted-foreground" />
        )}
      </span>
    );
    const showDownloadButton = Boolean(metadata?.proxy_url);

    return (
      <span
        className="group relative inline-flex items-center gap-1.5 pl-1.5 pr-5 py-1 ml-0.5 mr-0.5 bg-muted rounded border cursor-pointer border-border hover:border-muted-foreground transition-colors align-bottom"
        onClick={handleClick}
        onDoubleClick={onDoubleClickEdit}
        role="button"
        tabIndex={0}
      >
        {thumbnailContent}
        <span className="flex flex-col min-w-0">
          <span className="text-xs text-muted-foreground truncate max-w-[120px]">
            {displayName}
          </span>
          {metadataLine && (
            <span className="text-2xs text-muted-foreground/70 truncate max-w-[120px]">
              {metadataLine}
            </span>
          )}
        </span>
        {editor.isEditable() && (
          <button
            onClick={handleDelete}
            className="absolute top-1 right-1 w-4 h-4 rounded-full bg-foreground/70 hover:bg-destructive flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            aria-label={t('kanban.removeImage')}
            type="button"
          >
            <X className="w-2.5 h-2.5 text-background" />
          </button>
        )}
        {showDownloadButton ? (
          <button
            onClick={handleDownload}
            className={
              editor.isEditable()
                ? 'absolute top-1 right-6 w-4 h-4 rounded-full bg-foreground/70 hover:bg-foreground flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity'
                : 'absolute top-1 right-1 w-4 h-4 rounded-full bg-foreground/70 hover:bg-foreground flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity'
            }
            aria-label={t('kanban.downloadAttachment')}
            type="button"
          >
            <Download className="w-2.5 h-2.5 text-background" />
          </button>
        ) : null}
      </span>
    );
  }

  const config: DecoratorNodeConfig<ImageData> = {
    type: 'image',
    serialization: {
      format: 'inline',
      pattern: /!\[([^\]]*)\]\(([^)]+)\)/,
      trigger: ')',
      serialize: (data) => `![${data.altText}](${data.src})`,
      deserialize: (match) => ({ src: match[2], altText: match[1] }),
    },
    component: ImageComponent,
    domStyle: {
      display: 'inline-block',
      maxWidth: '100%',
      paddingLeft: '2px',
      paddingRight: '2px',
      verticalAlign: 'bottom',
    },
    keyboardSelectable: false,
    importDOM: (createNode) => ({
      img: () => ({
        conversion: (element: HTMLElement) => {
          const imageElement = element as HTMLImageElement;
          return {
            node: createNode({
              src: imageElement.getAttribute('src') || '',
              altText: imageElement.getAttribute('alt') || '',
            }),
          };
        },
        priority: 0,
      }),
    }),
    exportDOM: (data) => {
      const img = document.createElement('img');
      img.setAttribute('src', data.src);
      img.setAttribute('alt', data.altText);
      return img;
    },
  };

  const result = createDecoratorNode(config);

  return {
    ImageComponent,
    ImageNode: result.Node,
    $createImageNode: (src: string, altText: string) =>
      result.createNode({ src, altText }),
    $isImageNode: result.isNode,
    IMAGE_TRANSFORMER: result.transformers[0],
  };
}
