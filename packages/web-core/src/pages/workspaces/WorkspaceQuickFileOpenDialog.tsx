import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AtIcon,
  MagnifyingGlassIcon,
  SpinnerIcon,
} from '@phosphor-icons/react';
import { useTheme } from '@/shared/hooks/useTheme';
import { getActualTheme } from '@/shared/lib/theme';
import { getFileIcon } from '@/shared/lib/fileTypeIcon';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { cn } from '@/shared/lib/utils';
import { formatWorkspaceChatFileMention } from '@/shared/lib/workspaceChatMention';
import { useWorkspaceRepo } from '@/shared/hooks/useWorkspaceRepo';
import { useDiffs } from '@/shared/stores/useWorkspaceDiffStore';
import { openInWorkbench } from '@/shared/stores/useWorkbenchInspectorStore';

function isDotPath(filePath: string): boolean {
  return filePath.split('/').some((seg) => seg.startsWith('.'));
}

function isSubsequenceMatch(haystack: string, needle: string): boolean {
  let hi = 0;
  let ni = 0;
  while (hi < haystack.length && ni < needle.length) {
    if (haystack[hi] === needle[ni]) {
      ni += 1;
    }
    hi += 1;
  }
  return ni === needle.length;
}

export function rankQuickOpenFiles(
  files: string[],
  rawQuery: string,
  diffPaths?: ReadonlySet<string>
): string[] {
  const query = rawQuery.trim().toLowerCase();

  if (!query) {
    return [...files]
      .sort((a, b) => {
        const aDiff = diffPaths?.has(a) ? 0 : 1;
        const bDiff = diffPaths?.has(b) ? 0 : 1;
        if (aDiff !== bDiff) return aDiff - bDiff;

        const aDot = isDotPath(a) ? 1 : 0;
        const bDot = isDotPath(b) ? 1 : 0;
        if (aDot !== bDot) return aDot - bDot;

        const aDepth = a.split('/').length;
        const bDepth = b.split('/').length;
        if (aDepth !== bDepth) return aDepth - bDepth;

        return a.localeCompare(b, undefined, {
          numeric: true,
          sensitivity: 'base',
        });
      })
      .slice(0, 60);
  }

  const scored: Array<{ path: string; score: number; dot: number }> = [];
  for (const filePath of files) {
    const base = (filePath.split('/').pop() ?? filePath).toLowerCase();
    const lowerPath = filePath.toLowerCase();

    let score = -1;
    if (base === query) score = 0;
    else if (base.startsWith(query)) score = 1;
    else if (base.includes(query)) score = 2;
    else if (lowerPath.includes(query)) score = 3;
    else if (isSubsequenceMatch(base, query)) score = 4;
    else if (isSubsequenceMatch(lowerPath, query)) score = 5;

    if (score >= 0) {
      scored.push({
        path: filePath,
        score,
        dot: isDotPath(filePath) ? 1 : 0,
      });
    }
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const aDiff = diffPaths?.has(a.path) ? 0 : 1;
    const bDiff = diffPaths?.has(b.path) ? 0 : 1;
    if (aDiff !== bDiff) return aDiff - bDiff;
    if (a.dot !== b.dot) return a.dot - b.dot;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.path.localeCompare(b.path, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  return scored.slice(0, 60).map((s) => s.path);
}

export interface WorkspaceQuickFileOpenDialogProps {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WorkspaceQuickFileOpenDialog({
  workspaceId,
  open,
  onOpenChange,
}: WorkspaceQuickFileOpenDialogProps) {
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const diffs = useDiffs();
  const { repos } = useWorkspaceRepo(workspaceId);
  const singleRepoName = repos.length === 1 ? repos[0].name : null;
  const defaultWorkingDir =
    repos.length === 1 ? repos[0].default_working_dir : null;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const diffPathSet = useMemo(() => {
    const set = new Set<string>();
    for (const d of diffs) {
      const p = (d.newPath ?? d.oldPath ?? '').replace(/^\/+/, '');
      if (p) set.add(p);
    }
    return set;
  }, [diffs]);

  const { data: files = [], isLoading } = useQuery<string[]>({
    queryKey: ['workbench-folder-files', workspaceId],
    queryFn: async () => {
      const response = await makeLocalApiRequest(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/files/index`
      );
      if (!response.ok) return [];
      const body = (await response.json()) as {
        success?: boolean;
        data?: { files?: string[] };
      };
      return body?.success && Array.isArray(body.data?.files)
        ? body.data.files
        : [];
    },
    enabled: open && Boolean(workspaceId),
    staleTime: 10_000,
  });

  const results = useMemo(
    () => rankQuickOpenFiles(files, query, diffPathSet),
    [diffPathSet, files, query]
  );

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(id);
  }, [open, workspaceId]);

  useEffect(() => {
    setActiveIndex((idx) =>
      results.length === 0 ? 0 : Math.min(idx, results.length - 1)
    );
  }, [results.length]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  const dismiss = () => {
    onOpenChange(false);
    openerRef.current?.focus();
  };

  const openSelected = (filePath: string) => {
    const hasDiff = diffPathSet.has(filePath);
    openInWorkbench(workspaceId, {
      type: 'file',
      path: filePath,
      hasDiff,
      preferCode: !hasDiff,
    });
    onOpenChange(false);
  };

  const insertSelectedToChat = (filePath: string) => {
    const markdown = formatWorkspaceChatFileMention(filePath, {
      singleRepoName,
      defaultWorkingDir,
    });
    if (!markdown) return;
    window.dispatchEvent(
      new CustomEvent('hivekanban:insert-chat-markdown', {
        detail: { workspaceId, markdown },
      })
    );
    onOpenChange(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mở nhanh tệp trong workspace"
      onClick={dismiss}
      className="fixed inset-0 z-[120] flex items-start justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-primary shadow-2xl animate-in fade-in-0 zoom-in-95 duration-150 ease-out"
      >
        <div className="flex items-center gap-2 border-b border-border bg-secondary/40 px-3 py-2.5">
          <MagnifyingGlassIcon className="size-4 shrink-0 text-sky-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                dismiss();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (results.length > 0) {
                  setActiveIndex((i) => (i + 1) % results.length);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (results.length > 0) {
                  setActiveIndex(
                    (i) => (i - 1 + results.length) % results.length
                  );
                }
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const target = results[activeIndex];
                if (!target) return;
                if (e.metaKey || e.ctrlKey) {
                  insertSelectedToChat(target);
                } else {
                  openSelected(target);
                }
              }
            }}
            placeholder="Nhập tên hoặc đường dẫn tệp để mở nhanh…"
            className="flex-1 min-w-0 bg-transparent font-ibm-plex-mono text-xs text-high placeholder:text-low outline-none"
          />
          <span className="rounded border border-border bg-primary px-1.5 py-0.5 font-ibm-plex-mono text-[10px] text-low">
            {files.length} tệp
          </span>
        </div>

        <div className="max-h-[360px] overflow-y-auto py-1">
          {isLoading ? (
            <div className="flex items-center gap-2 px-4 py-4 text-xs text-low">
              <SpinnerIcon className="size-4 animate-spin" />
              <span>Đang lập danh sách tệp…</span>
            </div>
          ) : results.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-low">
              Không tìm thấy tệp nào khớp từ khoá.
            </div>
          ) : (
            results.map((filePath, idx) => {
              const Icon = getFileIcon(filePath, actualTheme);
              const lastSlash = filePath.lastIndexOf('/');
              const fileName =
                lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
              const dirPart =
                lastSlash >= 0 ? filePath.slice(0, lastSlash) : '';
              const isSelected = idx === activeIndex;
              const isModified = diffPathSet.has(filePath);

              return (
                <div
                  key={filePath}
                  className={cn(
                    'group flex items-center justify-between gap-2 px-3 py-1.5 transition-colors',
                    isSelected ? 'bg-brand/15' : 'hover:bg-secondary/50'
                  )}
                >
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => openSelected(filePath)}
                    className="flex flex-1 min-w-0 items-center justify-between gap-2 text-left"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="size-4 shrink-0" />
                      <span
                        className={cn(
                          'truncate text-xs',
                          isSelected
                            ? 'font-semibold text-high'
                            : 'font-medium text-normal'
                        )}
                      >
                        {fileName}
                      </span>
                      {isModified && (
                        <span className="size-1.5 rounded-full bg-amber-400 shrink-0" />
                      )}
                    </span>
                    {dirPart && (
                      <span className="truncate font-ibm-plex-mono text-[10.5px] text-low max-w-[45%]">
                        {dirPart}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      insertSelectedToChat(filePath);
                    }}
                    title="Chèn @đường_dẫn vào Chat"
                    aria-label={`Chèn @${fileName} vào Chat`}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border bg-primary text-low hover:text-sky-300 transition-opacity"
                  >
                    <AtIcon className="size-3.5" weight="bold" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border bg-secondary/30 px-3 py-1.5 text-[10.5px] text-low">
          <span>
            ↵ Mở tệp · ⌘/Ctrl+↵ Chèn @path vào Chat · ↑↓ Di chuyển · Esc Đóng
          </span>
        </div>
      </div>
    </div>
  );
}
