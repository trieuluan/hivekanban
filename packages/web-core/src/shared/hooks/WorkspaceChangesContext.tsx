import { createPortal } from 'react-dom';
import { PaperclipIcon } from '@phosphor-icons/react';
import type { LocalAttachmentMetadata } from '@vibe/ui/components/WorkspaceContext';
import { createContext, useContext, type ReactNode } from 'react';
import type { AuxiliaryGitPillState } from '@vibe/ui/components/AuxiliaryPaneHeader';

export const WorkspaceChangesContext = createContext<{
  workspaceId?: string;
  projectId?: string;
  artifactsCount: number;
  gitPill?: AuxiliaryGitPillState;
  button?: ReactNode;
  sources?: HTMLDivElement | null;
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
  if (!value.button || value.workspaceId !== workspaceId) return undefined;
  return (
    <>
      {value.button}
      {value.sources &&
        createPortal(
          <>
            {upload && (
              <label className="relative flex cursor-pointer items-center gap-2 rounded py-1 text-low hover:text-high focus-within:ring-1 focus-within:ring-brand">
                <PaperclipIcon className="size-icon-sm" />
                Đính kèm vào tin nhắn
                <input
                  className="absolute inset-0 w-full cursor-pointer opacity-0"
                  type="file"
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length) void upload(files);
                  }}
                />
              </label>
            )}
            {attachments.map((file, index) => (
              <a
                key={file.path + index}
                href={file.proxy_url}
                download={file.file_name}
                title={file.file_name}
                className="block truncate py-1 text-normal hover:text-high"
              >
                {file.file_name}
              </a>
            ))}
          </>,
          value.sources
        )}
    </>
  );
}
