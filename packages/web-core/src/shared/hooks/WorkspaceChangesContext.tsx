import { createPortal } from 'react-dom';
import { PaperclipIcon, PlusIcon } from '@phosphor-icons/react';
import type { LocalAttachmentMetadata } from '@vibe/ui/components/WorkspaceContext';
import { createContext, useContext, type ReactNode } from 'react';
import type { AuxiliaryGitPillState } from '@vibe/ui/components/AuxiliaryPaneHeader';
import { shouldRenderBottomComposerChangesButton } from './workspaceChangesSurface';

export const WorkspaceChangesContext = createContext<{
  workspaceId?: string;
  projectId?: string;
  artifactsCount: number;
  hasGit?: boolean;
  floatingIsland?: ReactNode;
  gitPill?: AuxiliaryGitPillState;
  sources?: HTMLDivElement | null;
  uploadSlot?: HTMLSpanElement | null;
}>({ artifactsCount: 0 });

export function useWorkspaceChanges() {
  return useContext(WorkspaceChangesContext);
}

export function useWorkspaceChangesButton({
  workspaceId,
  attachments,
  upload,
}: {
  workspaceId?: string;
  attachments: LocalAttachmentMetadata[];
  upload?: (files: File[]) => Promise<void>;
}) {
  const value = useWorkspaceChanges();
  if (
    !shouldRenderBottomComposerChangesButton({
      hasGit: value.hasGit,
      contextWorkspaceId: value.workspaceId,
      composerWorkspaceId: workspaceId,
    })
  ) {
    return undefined;
  }
  return (
    <>
      {upload &&
        value.uploadSlot &&
        createPortal(
          <label
            title="Đính kèm tệp vào tin nhắn"
            aria-label="Đính kèm tệp vào tin nhắn"
            className="relative inline-flex cursor-pointer items-center justify-center rounded-md p-1 text-low transition-colors hover:bg-panel hover:text-high focus-within:ring-1 focus-within:ring-brand"
          >
            <PlusIcon className="size-3.5" weight="bold" />
            <input
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              type="file"
              multiple
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length) void upload(files);
              }}
            />
          </label>,
          value.uploadSlot
        )}
      {value.sources &&
        attachments.length > 0 &&
        createPortal(
          <>
            {attachments.map((file, index) => (
              <a
                key={file.path + index}
                href={file.proxy_url}
                download={file.file_name}
                title={file.file_name}
                className="flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-normal transition-colors hover:bg-panel hover:text-high"
              >
                <PaperclipIcon className="size-3.5 shrink-0 text-brand" />
                <span className="truncate">{file.file_name}</span>
              </a>
            ))}
          </>,
          value.sources
        )}
    </>
  );
}
