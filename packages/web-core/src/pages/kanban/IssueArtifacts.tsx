import {
  artifactKey as key,
  type ArtifactSummary,
} from '@/shared/hooks/useArtifacts';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MarkdownPre } from '@/shared/components/MarkdownBlock';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { EXTENSION_TO_FILE_FORMAT } from '@pierre/diffs';
import { File as CodeFileViewer } from '@pierre/diffs/react';
import { InteractiveImageViewer } from '@vibe/ui/components/InteractiveImageViewer';
import {
  ArrowSquareOutIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  CopyIcon,
  DownloadSimpleIcon,
  FileHtmlIcon,
  FileTextIcon,
  ImageIcon,
  ListIcon,
  MagnifyingGlassIcon,
  SquaresFourIcon,
  TrashIcon,
  VideoCameraIcon,
  XIcon,
} from '@phosphor-icons/react';
import { cn } from '@/shared/lib/utils';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { getDesktopBridge, isDesktopMac } from '@vibe/ui/lib/platform';

export type Artifact = ArtifactSummary & {
  execution_id: string;
  created_at: string;
};

// Stable renderers keep source/expanded state when the lightbox toolbar updates.
const lightboxMarkdown: Components = {
  pre: ({ children }) => <MarkdownPre theme="dark">{children}</MarkdownPre>,
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
};
const artifactPageSize = 60;
const previewLimit = 2 * 1024 * 1024;

export function fileUrl(issueId: string, path: string) {
  return `/api/issues/${issueId}/artifacts/file?${new URLSearchParams({ path })}`;
}

export function size(bytes: number) {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`;
}

function formatRelativeTime(iso: string): { label: string; isRecent: boolean } {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return { label: '', isRecent: false };
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return { label: 'Vừa xong', isRecent: true };
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return { label: `${mins} phút trước`, isRecent: mins <= 5 };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { label: `${hours} giờ trước`, isRecent: false };
  return {
    label: new Date(ts).toLocaleDateString('vi-VN'),
    isRecent: false,
  };
}

export function outputs(description: string | null, files: { name: string }[]) {
  const line = description?.match(/^\s*Outputs\s*:\s*(.*)$/im)?.[1];
  if (!line) return [];
  return Array.from(line.matchAll(/(\d+)\s*[×x]\s*([a-z0-9]+)/gi), (match) => {
    const extension = match[2].toUpperCase();
    return {
      extension,
      expected: Number(match[1]),
      actual: files.filter((file) =>
        file.name.toUpperCase().endsWith(`.${extension}`)
      ).length,
    };
  });
}

const NON_TEXT_PREVIEW_EXT_RE =
  /\.(?:html?|md|markdown|mdown|svg|wasm|potx|dta|mat)$/i;
const EXTRA_TEXT_ARTIFACT_EXT_RE =
  /\.(?:txt|ndjson|mts|cts|srt|vtt|ass|lock|gitignore|gitattributes|dockerignore|editorconfig|npmrc|yarnrc|nvmrc)$/i;
const EXTRA_TEXT_ARTIFACT_BASENAME_RE =
  /^(?:Dockerfile|Makefile|Procfile|Justfile|Gemfile|Rakefile|Brewfile|CMakeLists\.txt|CODEOWNERS|COMMIT_EDITMSG|\.(?:gitignore|gitattributes|dockerignore|editorconfig|npmrc|yarnrc|nvmrc)|\.env(?:\..+)?)$/i;
const EXTRA_TEXT_ARTIFACT_MIME_RE =
  /^application\/(?:json|ld\+json|ndjson|x-ndjson|javascript|x-javascript|typescript|x-typescript|xml|atom\+xml|rss\+xml|x-subrip|subrip|yaml|x-yaml|toml|x-toml|x-sh|x-shellscript|sql|x-sql|graphql|x-patch|x-diff|patch|x-ruby|x-python|x-python-code|x-perl|x-httpd-php)$/i;

function isSupportedTextArtifactName(fileName: string): boolean {
  const base = fileName.split('/').pop() ?? fileName;
  if (NON_TEXT_PREVIEW_EXT_RE.test(base)) return false;
  if (EXTRA_TEXT_ARTIFACT_BASENAME_RE.test(base)) return true;
  if (EXTRA_TEXT_ARTIFACT_EXT_RE.test(base)) return true;
  if (Object.prototype.hasOwnProperty.call(EXTENSION_TO_FILE_FORMAT, base)) {
    return true;
  }
  const ext = base.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
  if (!ext) return false;
  return Object.prototype.hasOwnProperty.call(EXTENSION_TO_FILE_FORMAT, ext);
}

function isSupportedTextArtifactMime(mime: string): boolean {
  if (mime === 'text/html') return false;
  return (
    mime.startsWith('text/') ||
    mime === 'application/octet-stream' ||
    EXTRA_TEXT_ARTIFACT_MIME_RE.test(mime)
  );
}

function resolveTextArtifactLang(fileName: string): 'dotenv' | undefined {
  const base = fileName.split('/').pop() ?? fileName;
  if (
    /^\.env(?:\.|$)/i.test(base) &&
    !/\.(?:sh|bash|zsh|bat|cmd|ps1|py|js|mjs|cjs|ts|json|ya?ml|toml|md)$/i.test(
      base
    )
  ) {
    return 'dotenv';
  }
  return undefined;
}

export function previewKind(file: Pick<Artifact, 'name' | 'mime'>) {
  if (/^image\/(png|jpeg|gif|webp|avif)$/.test(file.mime)) return 'image';
  if (file.mime.startsWith('video/')) return 'video';
  if (
    file.mime.startsWith('audio/') ||
    (file.mime === 'application/octet-stream' &&
      /\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(file.name))
  )
    return 'audio';
  if (
    /\.(?:md|markdown|mdown)$/i.test(file.name) &&
    ['text/markdown', 'text/plain', 'application/octet-stream'].includes(
      file.mime
    )
  )
    return 'markdown';
  if (/\.html?$/i.test(file.name) && file.mime === 'text/html') return 'html';
  if (
    isSupportedTextArtifactName(file.name) &&
    isSupportedTextArtifactMime(file.mime)
  )
    return 'text';
  return 'unsupported';
}

export function formatJsonContent(fileName: string, content: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) {
    return content
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line, idx) => {
        try {
          const parsed = JSON.parse(line);
          return `// #${idx + 1}\n${JSON.stringify(parsed, null, 2)}`;
        } catch {
          return line;
        }
      })
      .join('\n\n');
  }
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}

export function safeHtml(content: string) {
  const template = document.createElement('template');
  template.innerHTML = content;
  template.content
    .querySelectorAll(
      'script, iframe, frame, object, embed, base, meta, link, form'
    )
    .forEach((element) => element.remove());
  template.content.querySelectorAll('*').forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      if (
        /^on/i.test(attribute.name) ||
        /^(href|src|srcset|action|formaction|xlink:href)$/i.test(attribute.name)
      )
        element.removeAttribute(attribute.name);
    }
  });
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1">${template.innerHTML}`;
}

export function IssueArtifacts({
  issueId,
  description,
  onOpenArtifact,
}: {
  issueId: string;
  description: string | null;
  onOpenArtifact?: (file: Artifact) => void;
}) {
  const {
    data: files = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: [...key, issueId],
    queryFn: async (): Promise<Artifact[]> => {
      const response = await fetch(`/api/issues/${issueId}/artifacts`);
      if (!response.ok) throw new Error('Could not load artifacts');
      const body = await response.json();
      if (!body.success)
        throw new Error(body.message || 'Could not load artifacts');
      return body.data;
    },
    refetchInterval: 5000,
  });
  const client = useQueryClient();
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [typeFilter, setTypeFilter] = useState<
    'all' | 'image' | 'html' | 'markdown'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest' | 'name'>(
    'newest'
  );
  const typeCounts = useMemo(() => {
    let image = 0;
    let html = 0;
    let markdown = 0;
    for (const f of files) {
      const k = previewKind(f);
      if (k === 'image') image += 1;
      else if (k === 'html') html += 1;
      else if (k === 'markdown') markdown += 1;
    }
    return { image, html, markdown };
  }, [files]);
  const sortedFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = files.filter((f) => {
      if (typeFilter !== 'all' && previewKind(f) !== typeFilter) return false;
      if (q && !f.name.toLowerCase().includes(q)) return false;
      return true;
    });
    const next = [...filtered];
    next.sort((a, b) => {
      if (sortOrder === 'name') {
        return a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
      }
      const ta = Date.parse(a.created_at) || 0;
      const tb = Date.parse(b.created_at) || 0;
      if (ta !== tb) {
        return sortOrder === 'newest' ? tb - ta : ta - tb;
      }
      return a.path.localeCompare(b.path);
    });
    return next;
  }, [files, searchQuery, sortOrder, typeFilter]);
  const [selected, setSelected] = useState<Artifact | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [expandedOldGroups, setExpandedOldGroups] = useState<
    Record<string, boolean>
  >({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  useEffect(() => setLimits({}), [issueId, searchQuery, typeFilter, sortOrder]);
  const [pruning, setPruning] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  const scopeGroups = useMemo(() => {
    const map = new Map<
      string,
      { id: string; files: Artifact[]; latestTs: number; totalSize: number }
    >();
    for (const file of sortedFiles) {
      const scopeId = file.execution_id || 'default';
      const ts = Date.parse(file.created_at) || 0;
      const existing = map.get(scopeId);
      if (existing) {
        existing.files.push(file);
        existing.latestTs = Math.max(existing.latestTs, ts);
        existing.totalSize += file.size;
      } else {
        map.set(scopeId, {
          id: scopeId,
          files: [file],
          latestTs: ts,
          totalSize: file.size,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestTs - a.latestTs);
  }, [sortedFiles]);

  const latestGroup = scopeGroups[0] ?? null;
  const oldGroups = scopeGroups.slice(1);
  const navigableFiles = useMemo(() => {
    if (!latestGroup) return files;
    const visible = [...latestGroup.files];
    for (const g of oldGroups) {
      if (expandedOldGroups[g.id]) visible.push(...g.files);
    }
    return visible.length > 0 ? visible : files;
  }, [latestGroup, oldGroups, expandedOldGroups, files]);

  async function removeFiles(
    targetFiles: Artifact[],
    title: string,
    message: string
  ) {
    const result = await ConfirmDialog.show({
      title,
      message,
      confirmText: 'Xoá',
      variant: 'destructive',
    });
    if (result !== 'confirmed') return;
    setDeleteError('');
    setPruning(true);
    try {
      await Promise.all(
        targetFiles.map(async (f) => {
          const response = await fetch(
            `/api/issues/${issueId}/artifacts?${new URLSearchParams({ path: f.path })}`,
            { method: 'DELETE' }
          );
          if (!response.ok || !(await response.json()).success) {
            throw new Error();
          }
        })
      );
      if (selected && targetFiles.some((f) => f.path === selected.path)) {
        setSelected(null);
      }
      await client.invalidateQueries({ queryKey: key });
    } catch {
      setDeleteError('Could not delete artifact. Please try again.');
    } finally {
      setPruning(false);
    }
  }

  async function remove(file: Artifact) {
    await removeFiles(
      [file],
      'Delete artifact?',
      `Permanently delete “${file.path}”? This cannot be undone.`
    );
  }

  return (
    <section className="p-base space-y-base" aria-label="Artifacts">
      {!isLoading &&
        !error &&
        outputs(description, files).map(
          ({ extension, actual, expected }, index) => (
            <p key={`${extension}-${index}`} className="text-low text-sm">
              {extension} {actual}/{expected}
            </p>
          )
        )}
      {isLoading && <p className="text-low">Loading artifacts…</p>}
      {error && (
        <p role="alert" className="text-error">
          Could not load artifacts. Try again.
        </p>
      )}
      {deleteError && (
        <p role="alert" className="text-error">
          {deleteError}
        </p>
      )}
      {!isLoading && !error && files.length === 0 && (
        <p className="text-low">No artifacts yet</p>
      )}
      {files.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
          <div
            role="group"
            aria-label="Lọc loại artifacts"
            className="inline-flex min-w-0 items-center gap-0.5 rounded-md border border-border bg-panel p-0.5"
          >
            {(
              [
                { id: 'all', label: 'Tất cả', count: files.length },
                { id: 'image', label: 'Ảnh', count: typeCounts.image },
                { id: 'html', label: 'HTML', count: typeCounts.html },
                { id: 'markdown', label: 'MD', count: typeCounts.markdown },
              ] as const
            )
              .filter((opt) => opt.id === 'all' || opt.count > 0)
              .map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={typeFilter === opt.id}
                  onClick={() => setTypeFilter(opt.id)}
                  className={cn(
                    'whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors',
                    typeFilter === opt.id
                      ? 'bg-secondary text-high'
                      : 'text-low hover:text-normal'
                  )}
                >
                  {opt.id === 'all' ? opt.label : `${opt.label} ${opt.count}`}
                </button>
              ))}
          </div>

          <div className="relative min-w-[90px] flex-1">
            <MagnifyingGlassIcon
              className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-low"
              aria-hidden
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm tệp…"
              aria-label="Tìm tệp artifacts"
              className="h-7 w-full rounded-md border border-border bg-panel pl-7 pr-6 text-[11px] text-normal placeholder:text-low/70 focus-visible:border-brand focus-visible:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Xoá từ khoá tìm kiếm"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-low hover:text-high"
              >
                <XIcon className="size-3" aria-hidden />
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <select
              aria-label="Sắp xếp artifacts"
              value={sortOrder}
              onChange={(e) =>
                setSortOrder(e.target.value as 'newest' | 'oldest' | 'name')
              }
              className="h-7 rounded-md border border-border bg-panel px-2 text-[11px] font-medium text-normal focus-visible:border-brand focus-visible:outline-none"
            >
              <option value="newest">Mới nhất</option>
              <option value="oldest">Cũ nhất</option>
              <option value="name">Tên A–Z</option>
            </select>
            <div
              role="group"
              aria-label="Kiểu xem artifacts"
              className="inline-flex items-center gap-0.5 rounded-md border border-border bg-panel p-0.5"
            >
              {(
                [
                  { id: 'grid', label: 'Grid', icon: SquaresFourIcon },
                  { id: 'list', label: 'List', icon: ListIcon },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-label={mode.label}
                    title={mode.label}
                    aria-pressed={view === mode.id}
                    onClick={() => setView(mode.id)}
                    className={cn(
                      'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
                      view === mode.id
                        ? 'bg-brand text-white'
                        : 'text-low hover:text-normal'
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {files.length > 0 && sortedFiles.length === 0 && (
        <p className="py-6 text-center text-xs text-low">
          Không tìm thấy tệp phù hợp.
        </p>
      )}
      {oldGroups.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel/60 px-3 py-2 text-xs">
          <span className="text-low">
            Đang hiển thị bản mới nhất (
            <span className="font-mono text-high">
              {latestGroup?.id.slice(0, 8)}
            </span>
            ). Có <strong className="text-high">{oldGroups.length}</strong> nhóm
            cũ hơn ({oldGroups.reduce((acc, g) => acc + g.files.length, 0)} tệp
            · {size(oldGroups.reduce((acc, g) => acc + g.totalSize, 0))}).
          </span>
          <button
            type="button"
            disabled={pruning}
            onClick={() => {
              const oldFiles = oldGroups.flatMap((g) => g.files);
              void removeFiles(
                oldFiles,
                'Dọn các bản artifacts cũ?',
                `Xoá ${oldFiles.length} tệp thuộc ${oldGroups.length} nhóm cũ, chỉ giữ lại bản mới nhất?`
              );
            }}
            className="rounded-md border border-error/35 bg-error/10 px-2.5 py-1 text-[11px] font-medium text-error transition-colors hover:bg-error/20 disabled:opacity-50"
          >
            {pruning ? 'Đang dọn…' : 'Dọn bản cũ'}
          </button>
        </div>
      )}
      {scopeGroups.map((group, groupIdx) => {
        const limit = limits[group.id] ?? artifactPageSize;
        const isOld = groupIdx > 0;
        const isExpanded = !isOld || !!expandedOldGroups[group.id];
        return (
          <div key={group.id} className="space-y-2">
            {scopeGroups.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel/70 px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                      isOld
                        ? 'border-border bg-secondary text-low'
                        : 'border-brand/40 bg-brand/15 text-brand'
                    )}
                  >
                    {isOld ? 'Bản cũ' : 'Mới nhất'}
                  </span>
                  <span className="font-mono text-high" title={group.id}>
                    {group.id.slice(0, 8)}
                  </span>
                  <span className="text-low">
                    · {group.files.length} tệp · {size(group.totalSize)}
                  </span>
                </div>
                {isOld && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedOldGroups((prev) => ({
                          ...prev,
                          [group.id]: !prev[group.id],
                        }))
                      }
                      className="rounded border border-border bg-secondary/60 px-2 py-0.5 text-[11px] text-normal hover:bg-secondary hover:text-high"
                    >
                      {isExpanded ? 'Thu gọn' : 'Mở xem'}
                    </button>
                    <button
                      type="button"
                      disabled={pruning}
                      onClick={() =>
                        void removeFiles(
                          group.files,
                          'Xoá nhóm artifacts cũ?',
                          `Xoá ${group.files.length} tệp trong nhóm ${group.id.slice(0, 8)}?`
                        )
                      }
                      className="rounded border border-error/35 bg-error/10 px-2 py-0.5 text-[11px] text-error hover:bg-error/20 disabled:opacity-50"
                    >
                      Xoá
                    </button>
                  </div>
                )}
              </div>
            )}
            {isExpanded && (
              <div
                className={cn(
                  view === 'grid'
                    ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
                    : 'divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel/70'
                )}
              >
                {group.files.slice(0, limit).map((file) => {
                  const url = fileUrl(issueId, file.path);
                  const fileKind = previewKind(file);
                  const relTime = formatRelativeTime(file.created_at);
                  const isDiffFile =
                    fileKind === 'text' && /\.(?:patch|diff)$/i.test(file.name);
                  const typeLabel =
                    fileKind === 'image'
                      ? 'PNG'
                      : fileKind === 'html'
                        ? 'HTML'
                        : fileKind === 'markdown'
                          ? 'MD'
                          : fileKind === 'video'
                            ? 'VIDEO'
                            : fileKind === 'audio'
                              ? 'AUDIO'
                              : isDiffFile
                                ? 'DIFF'
                                : fileKind === 'text'
                                  ? 'CODE'
                                  : 'FILE';
                  const badgeClass =
                    fileKind === 'html'
                      ? 'border-brand/35 bg-brand/15 text-brand'
                      : fileKind === 'markdown'
                        ? 'border-sky-500/35 bg-sky-500/15 text-sky-400'
                        : isDiffFile
                          ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-400'
                          : 'border-white/15 bg-zinc-900/80 text-zinc-200';
                  return (
                    <article
                      key={file.path}
                      className={cn(
                        'group relative min-w-0',
                        view === 'list'
                          ? 'flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-secondary/40'
                          : 'flex flex-col overflow-hidden rounded-lg border border-border bg-panel/70 transition-colors hover:border-brand/40'
                      )}
                    >
                      <button
                        type="button"
                        aria-label={`Open ${file.name}`}
                        onClick={(event) => {
                          if (onOpenArtifact) {
                            onOpenArtifact(file);
                            return;
                          }
                          returnFocus.current = event.currentTarget;
                          setSelected(file);
                        }}
                        className={cn(
                          'min-w-0 text-left',
                          view === 'list'
                            ? 'flex flex-1 items-center gap-3'
                            : 'flex flex-1 flex-col'
                        )}
                      >
                        <span
                          className={cn(
                            'relative flex shrink-0 items-center justify-center overflow-hidden bg-secondary/40 text-low',
                            view === 'list'
                              ? 'h-10 w-14 rounded-md border border-border'
                              : 'h-36 w-full border-b border-border'
                          )}
                        >
                          {view === 'grid' && (
                            <span
                              className={cn(
                                'absolute left-2 top-2 z-10 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold backdrop-blur-sm',
                                badgeClass
                              )}
                            >
                              {typeLabel}
                            </span>
                          )}
                          {fileKind === 'image' ? (
                            <img
                              src={url}
                              alt=""
                              loading="lazy"
                              className="h-full w-full object-contain"
                            />
                          ) : view === 'list' ? (
                            <span className="font-mono text-[10px] font-semibold text-high">
                              {typeLabel}
                            </span>
                          ) : (
                            <span className="flex flex-col items-center gap-1.5 px-3 text-center">
                              <span
                                className={cn(
                                  'flex h-9 w-9 items-center justify-center rounded-lg border',
                                  badgeClass
                                )}
                              >
                                {fileKind === 'html' ? (
                                  <FileHtmlIcon
                                    className="size-5"
                                    weight="duotone"
                                  />
                                ) : fileKind === 'video' ? (
                                  <VideoCameraIcon
                                    className="size-5"
                                    weight="duotone"
                                  />
                                ) : (
                                  <FileTextIcon
                                    className="size-5"
                                    weight="duotone"
                                  />
                                )}
                              </span>
                              <span className="text-[11px] text-low">
                                {fileKind === 'html'
                                  ? 'Nhấn để mở prototype'
                                  : fileKind === 'markdown'
                                    ? 'Tài liệu Markdown'
                                    : 'Nhấn để xem'}
                              </span>
                            </span>
                          )}
                        </span>
                        <span
                          className={cn(
                            'block min-w-0',
                            view === 'grid' ? 'px-3 py-2.5 space-y-1' : 'flex-1'
                          )}
                        >
                          <span
                            title={file.name}
                            className="block truncate text-xs font-semibold text-high"
                          >
                            {file.name}
                          </span>
                          <span className="flex items-center justify-between gap-2 text-[11px] text-low tabular-nums">
                            <span className="truncate">
                              {relTime.label && (
                                <span
                                  className={cn(
                                    relTime.isRecent &&
                                      'font-medium text-emerald-400'
                                  )}
                                >
                                  {relTime.isRecent
                                    ? `● ${relTime.label}`
                                    : relTime.label}
                                </span>
                              )}
                              {relTime.label ? ' · ' : ''}
                              {size(file.size)}
                            </span>
                            {file.execution_id && (
                              <span className="shrink-0 font-mono text-[10px] text-low/80">
                                #{file.execution_id.slice(0, 6)}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                      <div
                        className={cn(
                          'flex shrink-0 items-center gap-1',
                          view === 'grid' && 'absolute right-2 top-2 z-10'
                        )}
                      >
                        <a
                          href={url}
                          download={file.name}
                          aria-label={`Download ${file.name}`}
                          title={`Tải ${file.name}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-panel/90 text-normal backdrop-blur-sm transition-colors hover:bg-secondary hover:text-high"
                        >
                          <DownloadSimpleIcon
                            className="size-3.5"
                            aria-hidden
                          />
                        </a>
                        <button
                          type="button"
                          aria-label={`Delete ${file.name}`}
                          title={`Xoá ${file.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void remove(file);
                          }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-panel/90 text-error backdrop-blur-sm transition-colors hover:border-error/40 hover:bg-error/15"
                        >
                          <TrashIcon className="size-3.5" aria-hidden />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
            {isExpanded && group.files.length > limit && (
              <button
                type="button"
                className="w-full rounded-md border border-border py-2 text-xs text-normal hover:bg-panel"
                onClick={() =>
                  setLimits((current) => ({
                    ...current,
                    [group.id]: limit + artifactPageSize,
                  }))
                }
              >
                Xem thêm{' '}
                {Math.min(artifactPageSize, group.files.length - limit)} tệp ·
                Đã hiện {limit}/{group.files.length}
              </button>
            )}
          </div>
        );
      })}
      <ArtifactLightbox
        issueId={issueId}
        selected={selected}
        setSelected={setSelected}
        navigableFiles={navigableFiles}
        returnFocus={returnFocus}
      />
    </section>
  );
}

export function lightboxViewportClassName(
  kind: ReturnType<typeof previewKind> | null,
  hasMultipleFiles: boolean
) {
  return cn(
    'relative flex min-h-0 min-w-0 flex-1',
    kind === 'image'
      ? 'overflow-hidden'
      : [
          'items-center justify-center overflow-auto',
          hasMultipleFiles ? 'p-4 sm:px-16 sm:py-6' : 'p-4 sm:p-6',
        ]
  );
}

export function ArtifactLightbox({
  issueId = '',
  inlineText,
  selected,
  setSelected,
  navigableFiles,
  returnFocus,
}: (
  | { issueId: string; inlineText?: never }
  | { inlineText: string; issueId?: never }
) & {
  selected: Artifact | null;
  setSelected: (file: Artifact | null) => void;
  navigableFiles: Artifact[];
  returnFocus: RefObject<HTMLElement>;
}) {
  const [remoteContent, setContent] = useState<string | null>(null);
  const content = inlineText ?? remoteContent;
  const [previewError, setPreviewError] = useState('');
  const [prettyJson, setPrettyJson] = useState(true);
  const [copied, setCopied] = useState(false);
  const [dimensions, setDimensions] = useState<{
    w: number;
    h: number;
  } | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const current = selected;
  const currentPath = selected?.path ?? null;
  const currentSize = selected?.size ?? 0;
  const kind = current ? previewKind(current) : null;
  const isJsonLike = Boolean(
    current && /\.(json|jsonl|ndjson)$/i.test(current.name)
  );
  const rawIndex = navigableFiles.findIndex(
    (file) => file.path === currentPath
  );
  const index = rawIndex >= 0 ? rawIndex : 0;
  const sanitizedHtml = useMemo(
    () => (kind === 'html' && content !== null ? safeHtml(content) : null),
    [kind, content]
  );
  const displayedText = useMemo(() => {
    if (kind !== 'text' || content === null || !current) return content;
    if (!isJsonLike || !prettyJson) return content;
    return formatJsonContent(current.name, content);
  }, [kind, content, current, isJsonLike, prettyJson]);

  useEffect(() => {
    setCopied(false);
    setDimensions(null);
    setContent(null);
    setPreviewError('');
    if (
      inlineText !== undefined ||
      !currentPath ||
      (kind !== 'markdown' && kind !== 'html' && kind !== 'text') ||
      currentSize > previewLimit
    )
      return;
    const controller = new AbortController();
    fetch(fileUrl(issueId, currentPath), {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('fetch failed');
        const length = Number(response.headers.get('content-length'));
        if (length > previewLimit) throw new Error('file too large');
        const blob = await response.blob();
        if (blob.size > previewLimit) throw new Error('file too large');
        return blob.text();
      })
      .then(setContent)
      .catch(() => {
        if (!controller.signal.aborted)
          setPreviewError('Không thể tải bản xem trước.');
      });
    return () => controller.abort();
  }, [inlineText, issueId, currentPath, currentSize, kind]);

  const open = current !== null;
  useEffect(() => {
    if (!open) return;
    const trigger = returnFocus.current;
    dialogRef.current?.focus();
    return () => trigger?.focus();
  }, [open, returnFocus]);

  useEffect(() => {
    if (!current) return;
    const dialog = dialogRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSelected(null);
      } else if (event.key === 'Tab' && dialog) {
        const items = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex="0"]'
          )
        );
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (!dialog.contains(active) || (event.shiftKey && active === first)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      } else if (
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        navigableFiles.length > 1
      ) {
        event.preventDefault();
        event.stopPropagation();
        setSelected(
          navigableFiles[
            (index +
              (event.key === 'ArrowRight' ? 1 : -1) +
              navigableFiles.length) %
              navigableFiles.length
          ]
        );
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [current, navigableFiles, index, kind, setSelected]);

  const showMacTrafficLightClearance =
    getDesktopBridge() !== null && isDesktopMac();

  return (
    current &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={current.name}
        data-no-drag=""
        className="fixed inset-0 z-50 flex flex-col bg-zinc-950/95 select-none"
        onClick={() => setSelected(null)}
      >
        {/* Top floating bar */}
        <header
          data-no-drag=""
          className={cn(
            'flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-zinc-950/80 py-2.5',
            showMacTrafficLightClearance ? 'pl-[80px] pr-4' : 'px-4'
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {kind === 'image' ? (
              <ImageIcon className="size-4 shrink-0 text-brand" />
            ) : kind === 'video' ? (
              <VideoCameraIcon className="size-4 shrink-0 text-brand" />
            ) : kind === 'html' ? (
              <FileHtmlIcon className="size-4 shrink-0 text-brand" />
            ) : (
              <FileTextIcon className="size-4 shrink-0 text-brand" />
            )}
            <span className="truncate text-sm font-medium text-white">
              {current.name}
            </span>
            <span className="hidden shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-zinc-400 tabular-nums sm:inline-flex">
              {kind === 'image' && dimensions
                ? `${dimensions.w} × ${dimensions.h} · `
                : ''}
              {size(current.size)}
            </span>
            {navigableFiles.length > 1 && (
              <span className="shrink-0 rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-zinc-300 tabular-nums">
                {index + 1} / {navigableFiles.length}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {kind === 'text' && isJsonLike && (
              <div className="inline-flex items-center rounded-lg border border-white/10 bg-white/5 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPrettyJson(true)}
                  className={cn(
                    'rounded-md px-2 py-1 font-medium transition-colors',
                    prettyJson
                      ? 'bg-brand text-white'
                      : 'text-zinc-300 hover:text-white'
                  )}
                >
                  Format JSON
                </button>
                <button
                  type="button"
                  onClick={() => setPrettyJson(false)}
                  className={cn(
                    'rounded-md px-2 py-1 font-medium transition-colors',
                    !prettyJson
                      ? 'bg-brand text-white'
                      : 'text-zinc-300 hover:text-white'
                  )}
                >
                  Plain text
                </button>
              </div>
            )}
            {(kind === 'text' || kind === 'markdown' || kind === 'html') &&
              content !== null && (
                <button
                  type="button"
                  onClick={() => {
                    const textToCopy = displayedText ?? content;
                    void navigator.clipboard.writeText(textToCopy).then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Copy nội dung"
                  title="Copy nội dung"
                >
                  {copied ? (
                    <>
                      <CheckIcon
                        className="size-3.5 text-emerald-400"
                        weight="bold"
                      />
                      <span className="text-emerald-400">Đã copy</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              )}
            {inlineText === undefined && kind !== 'image' && (
              <>
                <a
                  href={fileUrl(issueId, current.path)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Mở tab mới"
                  title="Mở ở tab mới"
                >
                  <ArrowSquareOutIcon className="size-4" />
                </a>
                <a
                  href={fileUrl(issueId, current.path)}
                  download={current.name}
                  className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Tải xuống"
                  title="Tải xuống"
                >
                  <DownloadSimpleIcon className="size-4" />
                </a>
              </>
            )}
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
              aria-label="Đóng"
              title="Đóng (Esc)"
            >
              <XIcon className="size-4" />
            </button>
          </div>
        </header>

        {/* Main viewport */}
        <div
          className={lightboxViewportClassName(kind, navigableFiles.length > 1)}
        >
          {navigableFiles.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelected(
                  navigableFiles[
                    (index - 1 + navigableFiles.length) % navigableFiles.length
                  ]
                );
              }}
              className="fixed left-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white/80 shadow-lg backdrop-blur-sm transition-colors hover:bg-black/85 hover:text-white"
              aria-label="Tệp trước"
              title="Tệp trước (←)"
            >
              <CaretLeftIcon className="size-5" weight="bold" />
            </button>
          )}

          {kind === 'image' && (
            <InteractiveImageViewer
              src={fileUrl(issueId, current.path)}
              alt={current.name}
              toolbarLayout="bottom-floating"
              theme="dark"
              onDimensionsChange={setDimensions}
              onError={() => setPreviewError('Không thể tải bản xem trước.')}
              errorFallback={
                <p role="alert" className="text-sm text-red-300">
                  Không thể tải bản xem trước. Dùng nút Tải xuống.
                </p>
              }
              rightControls={
                <div className="flex items-center gap-1">
                  <a
                    href={fileUrl(issueId, current.path)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md border border-white/10 bg-white/5 p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                    aria-label="Mở tab mới"
                    title="Mở ở tab mới"
                  >
                    <ArrowSquareOutIcon className="size-3.5" />
                  </a>
                  <a
                    href={fileUrl(issueId, current.path)}
                    download={current.name}
                    className="rounded-md border border-white/10 bg-white/5 p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                    aria-label="Tải xuống"
                    title="Tải xuống"
                  >
                    <DownloadSimpleIcon className="size-3.5" />
                  </a>
                </div>
              }
            />
          )}
          {kind === 'video' && !previewError && (
            <video
              controls
              preload="metadata"
              src={fileUrl(issueId, current.path)}
              onClick={(e) => e.stopPropagation()}
              onError={() => setPreviewError('Không thể tải bản xem trước.')}
              className="max-h-full max-w-full rounded-lg bg-black shadow-2xl"
            />
          )}
          {kind === 'audio' && !previewError && (
            <div
              className="flex w-full max-w-lg flex-col items-center gap-3 rounded-xl border border-white/10 bg-zinc-900 p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-sm font-medium text-zinc-100">
                {current.name}
              </p>
              <audio
                controls
                preload="metadata"
                src={fileUrl(issueId, current.path)}
                onError={() => setPreviewError('Không thể tải bản xem trước.')}
                className="w-full"
              />
            </div>
          )}
          {(kind === 'markdown' || kind === 'html' || kind === 'text') &&
            current.size <= previewLimit &&
            !previewError && (
              <div
                className="mx-auto flex h-full w-full max-w-4xl flex-col select-text"
                onClick={(e) => e.stopPropagation()}
              >
                {content === null && (
                  <p className="m-auto text-sm text-zinc-300">
                    Loading preview…
                  </p>
                )}
                {kind === 'markdown' && content !== null && (
                  <article
                    key={current.path}
                    tabIndex={0}
                    className="min-h-0 max-w-none space-y-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:text-lg [&_h3]:font-medium [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-white/10 [&_:not(pre)>code]:px-1 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-white/15 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-white/15 [&_td]:px-2 [&_td]:py-1 [&_blockquote]:border-l-2 [&_blockquote]:border-white/20 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-300 flex-1 overflow-auto break-words rounded-lg border border-white/10 bg-zinc-900 p-4 text-zinc-100"
                  >
                    <ReactMarkdown
                      skipHtml
                      remarkPlugins={[remarkGfm]}
                      components={lightboxMarkdown}
                    >
                      {content}
                    </ReactMarkdown>
                  </article>
                )}
                {kind === 'html' && sanitizedHtml !== null && (
                  <iframe
                    title={current.name}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={sanitizedHtml}
                    className="min-h-0 w-full flex-1 rounded-lg bg-white"
                  />
                )}
                {kind === 'text' &&
                  displayedText !== null &&
                  (isJsonLike && !prettyJson ? (
                    <pre className="min-h-0 flex-1 overflow-auto rounded-lg border border-white/10 bg-zinc-900 p-5 font-mono text-xs leading-relaxed text-zinc-100 whitespace-pre-wrap select-text">
                      {displayedText}
                    </pre>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-white/10 bg-[#0d1117] select-text">
                      <CodeFileViewer
                        file={{
                          name:
                            isJsonLike && prettyJson
                              ? current.name.replace(
                                  /\.(jsonl|ndjson)$/i,
                                  '.jsonc'
                                )
                              : current.name,
                          contents: displayedText,
                          ...(resolveTextArtifactLang(current.name)
                            ? { lang: 'dotenv' as const }
                            : {}),
                        }}
                        options={{
                          themeType: 'dark',
                          theme: {
                            dark: 'github-dark',
                            light: 'github-light',
                          },
                          overflow: 'wrap',
                          disableFileHeader: true,
                        }}
                      />
                    </div>
                  ))}
              </div>
            )}
          {(kind === 'markdown' || kind === 'html' || kind === 'text') &&
            current.size > previewLimit && (
              <p className="text-sm text-zinc-300">
                Tệp quá lớn để xem trước.
                {inlineText === undefined
                  ? ' Dùng nút Tải xuống.'
                  : ' Dùng nút Copy.'}
              </p>
            )}
          {kind === 'unsupported' && (
            <p className="text-sm text-zinc-300">
              Không hỗ trợ xem trước loại tệp này. Dùng nút Tải xuống.
            </p>
          )}
          {previewError && kind !== 'image' && (
            <p role="alert" className="text-sm text-red-300">
              {previewError} Dùng nút Tải xuống.
            </p>
          )}

          {navigableFiles.length > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelected(
                  navigableFiles[(index + 1) % navigableFiles.length]
                );
              }}
              className="fixed right-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white/80 shadow-lg backdrop-blur-sm transition-colors hover:bg-black/85 hover:text-white"
              aria-label="Tệp tiếp theo"
              title="Tệp tiếp theo (→)"
            >
              <CaretRightIcon className="size-5" weight="bold" />
            </button>
          )}
        </div>

        {/* Bottom thumbnail filmstrip dock */}
        {navigableFiles.length > 1 && (
          <div
            className="mx-auto mb-4 flex max-w-[90vw] shrink-0 items-center gap-2 overflow-x-auto rounded-2xl border border-white/10 bg-zinc-900/90 p-2 shadow-2xl backdrop-blur-md"
            onClick={(e) => e.stopPropagation()}
          >
            {navigableFiles.map((item) => {
              const active = item.path === current.path;
              const itemKind = previewKind(item);
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => setSelected(item)}
                  title={item.name}
                  className={cn(
                    'flex h-12 w-12 shrink-0 flex-col items-center justify-center overflow-hidden rounded-lg border-2 transition-all',
                    active
                      ? 'scale-105 border-brand ring-2 ring-brand/30'
                      : 'border-white/10 bg-zinc-800/80 opacity-65 hover:opacity-100'
                  )}
                >
                  {itemKind === 'image' ? (
                    <img
                      src={fileUrl(issueId, item.path)}
                      alt={item.name}
                      className="h-full w-full object-cover"
                    />
                  ) : itemKind === 'html' ? (
                    <span className="font-mono text-[10px] font-bold text-brand">
                      &lt;/&gt;
                    </span>
                  ) : itemKind === 'markdown' ? (
                    <span className="font-mono text-[10px] font-bold text-sky-400">
                      MD
                    </span>
                  ) : itemKind === 'video' ? (
                    <VideoCameraIcon className="size-4 text-zinc-200" />
                  ) : itemKind === 'text' &&
                    /\.(?:patch|diff)$/i.test(item.name) ? (
                    <span className="font-mono text-[10px] font-bold text-emerald-400">
                      DIFF
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] font-bold text-zinc-300">
                      {itemKind === 'text' ? 'CODE' : 'FILE'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>,
      document.body
    )
  );
}
