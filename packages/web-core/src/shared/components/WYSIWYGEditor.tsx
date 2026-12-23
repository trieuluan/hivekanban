import { useTranslation } from 'react-i18next';
import {
  useMemo,
  useState,
  useCallback,
  memo,
  forwardRef,
  useImperativeHandle,
  useRef,
  useEffect,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { AutoFocusPlugin } from '@lexical/react/LexicalAutoFocusPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import {
  $convertFromMarkdownString,
  TRANSFORMERS,
  type Transformer,
} from '@lexical/markdown';
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin';
import { CodeBlockEscapePlugin } from '@vibe/ui/components/CodeBlockEscapePlugin';
import { InlineCodeBoundaryPlugin } from '@vibe/ui/components/InlineCodeBoundaryPlugin';
import {
  PrCommentNode,
  PR_COMMENT_TRANSFORMER,
  PR_COMMENT_EXPORT_TRANSFORMER,
} from '@vibe/ui/components/pr-comment-node';
import { createImageNode } from '@vibe/ui/components/image-node';
import { createAttachmentNode } from '@vibe/ui/components/attachment-node';
import {
  ComponentInfoNode,
  COMPONENT_INFO_TRANSFORMER,
  COMPONENT_INFO_EXPORT_TRANSFORMER,
  $isComponentInfoNode,
} from '@vibe/ui/components/component-info-node';
import { TABLE_TRANSFORMER } from '@vibe/ui/lib/table-transformer';
import {
  AttachmentOpenContext,
  MentionCatalogContext,
  MentionFileOpenContext,
  WorkspaceContext as EditorWorkspaceContext,
  SessionContext,
  LocalAttachmentsContext,
  type AttachmentOpenPayload,
  type LocalAttachmentMetadata,
  type MentionFileOpenPayload,
} from '@vibe/ui/components/WorkspaceContext';
import {
  MentionPillNode,
  MENTION_PILL_TRANSFORMER,
  MentionPillKeyboardPlugin,
} from '@vibe/ui/components/mention-pill-node';
import { TypeaheadOpenProvider } from '@vibe/ui/components/TypeaheadOpenContext';
import {
  FileTagTypeaheadPlugin,
  type MemoryMentionLike,
  type PluginMentionLike,
  type RepoLike,
  type SearchResultItemLike,
  type SkillMentionLike,
} from '@vibe/ui/components/FileTagTypeaheadPlugin';
import { useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { memoriesApi } from '@/shared/lib/api';
import { pluginsApi } from '@/shared/dialogs/settings/settings/plugins/pluginsApi';
import { SlashCommandTypeaheadPlugin } from '@vibe/ui/components/SlashCommandTypeaheadPlugin';
import { KeyboardCommandsPlugin } from '@vibe/ui/components/KeyboardCommandsPlugin';
import { ImageKeyboardPlugin } from '@vibe/ui/components/ImageKeyboardPlugin';
import { ComponentInfoKeyboardPlugin } from '@vibe/ui/components/ComponentInfoKeyboardPlugin';
import { ReadOnlyLinkPlugin } from '@vibe/ui/components/ReadOnlyLinkPlugin';
import { ClickableCodePlugin } from '@vibe/ui/components/ClickableCodePlugin';
import { ToolbarPlugin } from '@vibe/ui/components/ToolbarPlugin';
import { StaticToolbarPlugin } from '@vibe/ui/components/StaticToolbarPlugin';
import { PasteMarkdownPlugin } from '@vibe/ui/components/PasteMarkdownPlugin';
import { MarkdownSyncPlugin } from '@vibe/ui/components/MarkdownSyncPlugin';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { HeadingNode, QuoteNode } from '@lexical/rich-text';
import { ListNode, ListItemNode } from '@lexical/list';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import { CodeNode, CodeHighlightNode } from '@lexical/code';
import { CodeHighlightPlugin } from '@vibe/ui/components/CodeHighlightPlugin';
import { CODE_HIGHLIGHT_CLASSES } from '@vibe/ui/lib/code-highlight-theme';
import { ReadOnlyCodeNode, readOnlyCode } from './ReadOnlyCodeNode';
import { CodeCopyPlugin } from './CodeCopyPlugin';
import { LinkNode } from '@lexical/link';
import { TableNode, TableRowNode, TableCellNode } from '@lexical/table';
import { TablePlugin } from '@lexical/react/LexicalTablePlugin';
import { type EditorState, type LexicalEditor } from 'lexical';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { useDiffPaths } from '@/shared/stores/useWorkspaceDiffStore';
import { useWorkspaceFileIndex } from '@/shared/hooks/useWorkspaceFileIndex';
import { useSlashCommands } from '@/shared/hooks/useExecutorDiscovery';
import { useUiPreferencesStore } from '@/shared/stores/useUiPreferencesStore';
import { cn } from '@/shared/lib/utils';
import { repoApi, tagsApi } from '@/shared/lib/api';
import { searchTagsAndFiles } from '@/shared/lib/searchTagsAndFiles';
import { Button } from '@vibe/ui/components/Button';
import { Check, Clipboard, Pencil, Trash2 } from 'lucide-react';
import type { RepoItem } from '@/shared/types/selectionItems';
import { TagEditDialog } from '@/shared/dialogs/shared/TagEditDialog';
import { ImagePreviewDialog } from '@/shared/dialogs/wysiwyg/ImagePreviewDialog';
import { ArtifactPreviewDialog } from '@/shared/dialogs/wysiwyg/ArtifactPreviewDialog';
import {
  isImageFileOrMime,
  openInWorkbench,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  SelectionDialog,
  type SelectionPage,
} from '@/shared/dialogs/command-bar/SelectionDialog';
import {
  buildRepoSelectionPages,
  type RepoSelectionResult,
} from '@/shared/dialogs/command-bar/selections/repoSelection';
import { writeClipboardViaBridge } from '@/shared/lib/clipboard';
import type { SendMessageShortcut } from 'shared/types';
import type { BaseCodingAgent } from 'shared/types';

/** Markdown string representing the editor content */
export type SerializedEditorState = string;

type WysiwygProps = {
  placeholder?: string;
  /** Markdown string representing the editor content */
  value: SerializedEditorState;
  /** Full source when rendering a collapsed transcript preview. */
  copyValue?: string;
  onChange?: (state: SerializedEditorState) => void;
  onEditorStateChange?: (s: EditorState) => void;
  disabled?: boolean;
  onPasteFiles?: (files: File[]) => void;
  className?: string;
  /** Repo IDs for file search in typeahead */
  repoIds?: string[];
  /** Enables `/` command autocomplete (agent-specific). */
  executor?: BaseCodingAgent | null;
  onCmdEnter?: () => void;
  onShiftCmdEnter?: () => void;
  /** Keyboard shortcut mode for sending messages */
  sendShortcut?: SendMessageShortcut;
  /** Task attempt ID for resolving .vibe-attachments paths */
  workspaceId?: string;
  /** Session ID used for workspace-scoped APIs (attachments, slash command discovery) */
  sessionId?: string;
  /** Repo ID for slash commands when no workspace yet */
  repoId?: string;
  /** Local attachments for immediate rendering (before saved to server) */
  localAttachments?: LocalAttachmentMetadata[];
  /** Optional edit callback - shows edit button in read-only mode when provided */
  onEdit?: () => void;
  /** Optional delete callback - shows delete button in read-only mode when provided */
  onDelete?: () => void;
  /** Auto-focus the editor on mount */
  autoFocus?: boolean;
  /** Function to find a matching diff path for clickable inline code (only in read-only mode) */
  findMatchingDiffPath?: (text: string) => string | null;
  /** Callback when clickable inline code is clicked (only in read-only mode) */
  onCodeClick?: (fullPath: string) => void;
  /** Hide the copy/edit/delete action buttons in read-only mode */
  hideActions?: boolean;
  /** Show a static toolbar below the editor content */
  showStaticToolbar?: boolean;
  /** Save status indicator for static toolbar */
  saveStatus?: 'idle' | 'saved';
  /** Additional actions to render in static toolbar */
  staticToolbarActions?: ReactNode;
  /** Called when a toolbar button is clicked in preview mode to request edit */
  onRequestEdit?: () => void;
  /** Role scope used to filter @ plugin/skill mentions ('captain' or 'crew') */
  composerPlugin?: ReactNode;
  pluginRole?: 'captain' | 'crew';
};

/** Ref interface for WYSIWYGEditor, exposing imperative methods */
export interface WYSIWYGEditorRef {
  /** Focus the editor */
  focus: () => void;
}

const GENERIC_CLIPBOARD_IMAGE_BASE_NAMES = new Set([
  'image',
  'output',
  'clipboard',
  'pasted-image',
  'screenshot',
]);
const MAX_CLIPBOARD_PASTED_FILES = 10;

function getImageMimePriority(mimeType: string): number {
  if (mimeType === 'image/png') return 5;
  if (mimeType === 'image/webp') return 4;
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return 3;
  if (mimeType === 'image/gif') return 2;
  return 1;
}

function isGenericClipboardImageName(fileName: string): boolean {
  const baseName = fileName
    .replace(/\.[^.]+$/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  return GENERIC_CLIPBOARD_IMAGE_BASE_NAMES.has(baseName);
}

function dedupeClipboardFiles(files: File[]): File[] {
  if (files.length <= 1) {
    return files;
  }

  const uniqueByMetadata: File[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const key = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueByMetadata.push(file);
  }

  if (uniqueByMetadata.length <= 1) {
    return uniqueByMetadata;
  }

  const imageFiles = uniqueByMetadata.filter((f) =>
    f.type.startsWith('image/')
  );
  const nonImageFiles = uniqueByMetadata.filter(
    (f) => !f.type.startsWith('image/')
  );

  if (nonImageFiles.length > 0 || imageFiles.length <= 1) {
    return uniqueByMetadata.slice(0, MAX_CLIPBOARD_PASTED_FILES);
  }

  const nonGenericImageFiles = imageFiles.filter(
    (f) => !isGenericClipboardImageName(f.name)
  );

  if (imageFiles.length >= 3 && nonGenericImageFiles.length === 1) {
    return [nonGenericImageFiles[0]];
  }

  if (imageFiles.length >= 3 && nonGenericImageFiles.length === 0) {
    const [preferredImage] = [...imageFiles].sort((a, b) => {
      const priorityDiff =
        getImageMimePriority(b.type) - getImageMimePriority(a.type);
      if (priorityDiff !== 0) return priorityDiff;
      return b.size - a.size;
    });

    return preferredImage ? [preferredImage] : uniqueByMetadata;
  }

  return uniqueByMetadata.slice(0, MAX_CLIPBOARD_PASTED_FILES);
}

function getRepoDisplayName(repo: RepoLike): string {
  return repo.display_name || repo.name;
}

function toRepoItem(repo: RepoLike): RepoItem {
  return {
    id: repo.id,
    display_name: getRepoDisplayName(repo),
  };
}

/** Plugin to capture the Lexical editor instance into a ref */
function EditorRefPlugin({
  editorRef,
}: {
  editorRef: React.MutableRefObject<LexicalEditor | null>;
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    editorRef.current = editor;
  }, [editor, editorRef]);
  return null;
}

const WYSIWYGEditor = forwardRef<WYSIWYGEditorRef, WysiwygProps>(
  function WYSIWYGEditor(
    {
      placeholder = '',
      value,
      copyValue = value,
      onChange,
      onEditorStateChange,
      disabled = false,
      onPasteFiles,
      className,
      repoIds,
      executor = null,
      composerPlugin,
      onCmdEnter,
      onShiftCmdEnter,
      sendShortcut,
      workspaceId,
      sessionId,
      repoId,
      pluginRole,
      localAttachments,
      onEdit,
      onDelete,
      autoFocus = false,
      findMatchingDiffPath,
      onCodeClick,
      hideActions = false,
      showStaticToolbar = false,
      saveStatus,
      staticToolbarActions,
      onRequestEdit,
    }: WysiwygProps,
    ref: React.ForwardedRef<WYSIWYGEditorRef>
  ) {
    const { t } = useTranslation();
    // Ref to capture the Lexical editor instance for imperative methods
    const editorInstanceRef = useRef<LexicalEditor | null>(null);

    // Expose focus method via ref.
    // Guard: only pass a valid ref to useImperativeHandle. When the component
    // is rendered without a ref (e.g. the nested preview editor), React dev
    // mode may pass a frozen empty object which causes "Cannot add property
    // current, object is not extensible".
    const safeRef =
      typeof ref === 'function' || (ref && 'current' in ref) ? ref : null;
    useImperativeHandle(safeRef, () => ({
      focus: () => {
        editorInstanceRef.current?.focus();
      },
    }));

    // Copy button state
    const [copied, setCopied] = useState(false);
    const workspaceIdRef = useRef(workspaceId);
    workspaceIdRef.current = workspaceId;
    const disabledRef = useRef(Boolean(disabled));
    disabledRef.current = Boolean(disabled);
    const diffPaths = useDiffPaths();
    const workspaceFileLookup = useWorkspaceFileIndex(
      disabled ? undefined : workspaceId
    );
    const preferredRepoId = useUiPreferencesStore(
      (state) => state.fileSearchRepoId
    );
    const setFileSearchRepo = useUiPreferencesStore(
      (state) => state.setFileSearchRepo
    );
    const slashCommandsQuery = useSlashCommands(executor, {
      workspaceId: sessionId ? workspaceId : undefined,
      sessionId,
      repoId,
    });
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onCmdEnterRef = useRef(onCmdEnter);
    onCmdEnterRef.current = onCmdEnter;
    const handleExecuteSlashCommand = useCallback((commandPrompt: string) => {
      if (!onCmdEnterRef.current) return;
      if (onChangeRef.current) {
        flushSync(() => {
          onChangeRef.current?.(commandPrompt);
        });
      }
      onCmdEnterRef.current?.();
    }, []);
    const listRecentRepos = useCallback(async () => repoApi.listRecent(), []);
    const getRepoById = useCallback(async (targetRepoId: string) => {
      try {
        return await repoApi.getById(targetRepoId);
      } catch {
        return null;
      }
    }, []);
    const chooseRepo = useCallback(async (repos: RepoLike[]) => {
      const repoResult = (await SelectionDialog.show({
        initialPageId: 'selectRepo',
        pages: buildRepoSelectionPages(repos.map(toRepoItem)) as Record<
          string,
          SelectionPage
        >,
      })) as RepoSelectionResult | undefined;
      return repoResult;
    }, []);
    const queryClient = useQueryClient();
    const handleCreateTag = useCallback(async () => {
      try {
        const result = await TagEditDialog.show({
          tag: null,
        });
        if (result === 'saved') {
          void queryClient.invalidateQueries({ queryKey: ['tags', 'list'] });
          return true;
        }
        return false;
      } catch {
        return false;
      }
    }, [queryClient]);
    const searchFileTags = useCallback(
      async (
        query: string,
        options: { repoIds?: string[] }
      ): Promise<SearchResultItemLike[]> => {
        const results = await searchTagsAndFiles(query, options);
        const mappedResults: SearchResultItemLike[] = [];
        for (const result of results) {
          if (result.type === 'tag' && result.tag) {
            mappedResults.push({ type: 'tag', tag: result.tag });
          }
          if (result.type === 'file' && result.file) {
            mappedResults.push({ type: 'file', file: result.file });
          }
        }
        return mappedResults;
      },
      []
    );

    const { data: installedPlugins } = useQuery({
      queryKey: ['plugins', 'list'],
      queryFn: pluginsApi.list,
      staleTime: 60_000,
    });

    const { data: savedTags } = useQuery({
      queryKey: ['tags', 'list'],
      queryFn: () => tagsApi.list(),
      staleTime: 60_000,
    });

    const routeParams = useParams({ strict: false }) as {
      projectId?: string;
    };
    const activeProjectId = routeParams?.projectId;

    const { data: memoryMentions = [] } = useQuery({
      queryKey: [
        'memories',
        'catalog',
        workspaceId ?? activeProjectId ?? 'global',
      ],
      queryFn: async (): Promise<MemoryMentionLike[]> => {
        if (workspaceId) {
          const items = await memoriesApi.searchWorkspace(workspaceId);
          return items.map((item) => ({
            slug: item.memory.slug,
            category: item.memory.category,
            content: item.memory.content,
            scope: item.scope_kind,
            isOnDemand: item.memory.inject_mode === 'on_demand',
          }));
        }
        if (activeProjectId) {
          const page = await memoriesApi.getProjectPage(activeProjectId);
          return [
            ...page.direct.map((memory) => ({
              slug: memory.slug,
              category: memory.category,
              content: memory.content,
              scope: 'project',
              isOnDemand: memory.inject_mode === 'on_demand',
            })),
            ...page.inherited.map((item) => ({
              slug: item.memory.slug,
              category: item.memory.category,
              content: item.memory.content,
              scope: item.scope_kind,
              isOnDemand: item.memory.inject_mode === 'on_demand',
            })),
          ];
        }
        const globals = await memoriesApi.listGlobal({ status: 'active' });
        return globals.map((memory) => ({
          slug: memory.slug,
          category: memory.category,
          content: memory.content,
          scope: 'global',
          isOnDemand: memory.inject_mode === 'on_demand',
        }));
      },
      staleTime: 60_000,
    });

    const tagCatalogItems = useMemo(
      () =>
        (savedTags ?? []).map((t) => ({
          tag_name: t.tag_name,
          content: t.content,
        })),
      [savedTags]
    );

    const { pluginMentions, mcpMentions, skillMentions } = useMemo(() => {
      const pList: PluginMentionLike[] = [];
      const sList: SkillMentionLike[] = [];
      const matchesRole = (roles: string[]) => {
        if (!pluginRole) return true;
        if (pluginRole === 'captain') {
          return roles.includes('captain') || roles.includes('crew');
        }
        return roles.includes(pluginRole);
      };
      for (const plugin of installedPlugins ?? []) {
        if (!plugin.enabled) continue;
        const enabledSkills = plugin.skills.filter(
          (s) => s.enabled && matchesRole(s.roles)
        );
        const enabledMcps = plugin.mcp.filter(
          (m) => m.enabled && matchesRole(m.roles)
        );
        if (enabledSkills.length === 0 && enabledMcps.length === 0) continue;
        const roleSet = new Set<string>();
        for (const s of enabledSkills) {
          for (const r of s.roles) roleSet.add(r);
          const skillForCrewOnly =
            pluginRole === 'captain' &&
            !s.roles.includes('captain') &&
            s.roles.includes('crew');
          sList.push({
            id: `${plugin.name}:${s.name}`,
            name: s.name,
            plugin_name: plugin.name,
            description: plugin.skill_descriptions?.[s.name] ?? null,
            forCrewOnly: skillForCrewOnly,
            isOnDemand: s.injection_mode === 'on_demand',
          });
        }
        for (const m of enabledMcps) {
          for (const r of m.roles) roleSet.add(r);
        }
        const pluginForCrewOnly =
          pluginRole === 'captain' &&
          !roleSet.has('captain') &&
          roleSet.has('crew');
        const pluginIsOnDemand =
          enabledMcps.some((m) => m.injection_mode === 'on_demand') ||
          enabledSkills.some((s) => s.injection_mode === 'on_demand');
        pList.push({
          name: plugin.name,
          display_name: plugin.name,
          description: null,
          skills_count: enabledSkills.length,
          mcp_count: enabledMcps.length,
          roles: Array.from(roleSet),
          forCrewOnly: pluginForCrewOnly,
          isOnDemand: pluginIsOnDemand,
          mcp_names: enabledMcps.map((m) => m.name),
          skill_names: enabledSkills.map((s) => s.name),
        });
      }
      return {
        pluginMentions: pList,
        mcpMentions: pList.filter((p) => p.mcp_count > 0),
        skillMentions: sList,
      };
    }, [installedPlugins, pluginRole]);
    const handleCopy = useCallback(async () => {
      if (!copyValue) return;
      try {
        // Unescape markdown-escaped underscores for cleaner clipboard output
        const unescaped = copyValue.replace(/\\_/g, '_');
        await writeClipboardViaBridge(unescaped);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 400);
      } catch {
        // noop – bridge handles fallback
      }
    }, [copyValue]);
    const imageNodeDefinition = useMemo(
      () =>
        createImageNode({
          openImagePreview: (options) => {
            const wsId = workspaceIdRef.current;
            if (
              !options.preferLightbox &&
              disabledRef.current &&
              wsId &&
              options.imageUrl
            ) {
              openInWorkbench(wsId, {
                type: 'image',
                imageUrl: options.imageUrl,
                title: options.fileName || options.altText,
                mime: options.format
                  ? `image/${options.format.toLowerCase()}`
                  : undefined,
                sizeBytes:
                  options.sizeBytes != null
                    ? Number(options.sizeBytes)
                    : undefined,
              });
              return;
            }
            ImagePreviewDialog.show(options);
          },
        }),
      []
    );
    const handleOpenAttachment = useCallback(
      (payload: AttachmentOpenPayload) => {
        if (
          disabled &&
          workspaceId &&
          isImageFileOrMime(payload.label || payload.src)
        ) {
          openInWorkbench(workspaceId, {
            type: 'image',
            imageUrl: payload.url,
            title: payload.label,
            sizeBytes:
              payload.sizeBytes != null ? Number(payload.sizeBytes) : undefined,
          });
          return;
        }
        window.open(payload.url, '_blank', 'noopener,noreferrer');
      },
      [disabled, workspaceId]
    );
    const handleOpenMentionFile = useCallback(
      (payload: MentionFileOpenPayload) => {
        if (workspaceId) {
          openInWorkbench(workspaceId, {
            type: 'file',
            path: payload.path,
            sessionId,
            lineStart: payload.lineStart,
            lineEnd: payload.lineEnd,
          });
          return;
        }
        if (onCodeClick) {
          const suffix = payload.lineStart
            ? `#L${payload.lineStart}${payload.lineEnd && payload.lineEnd > payload.lineStart ? `-L${payload.lineEnd}` : ''}`
            : '';
          onCodeClick(`${payload.path}${suffix}`);
        }
      },
      [workspaceId, sessionId, onCodeClick]
    );
    const mentionCatalogValue = useMemo(
      () => ({
        editorRole: pluginRole,
        plugins: pluginMentions,
        skills: skillMentions,
        tags: tagCatalogItems,
        memories: memoryMentions,
      }),
      [
        pluginMentions,
        pluginRole,
        skillMentions,
        tagCatalogItems,
        memoryMentions,
      ]
    );
    const attachmentNodeDefinition = useMemo(
      () => createAttachmentNode(imageNodeDefinition.ImageComponent),
      [imageNodeDefinition]
    );
    const { ImageNode, IMAGE_TRANSFORMER, $isImageNode } = imageNodeDefinition;
    const { AttachmentNode, ATTACHMENT_TRANSFORMER } = attachmentNodeDefinition;

    // Full markdown transformers for both edit and display modes.
    // Custom element transformers come first for matching precedence.
    const allTransformers: Transformer[] = useMemo(
      () => [
        TABLE_TRANSFORMER,
        IMAGE_TRANSFORMER,
        ATTACHMENT_TRANSFORMER,
        PR_COMMENT_EXPORT_TRANSFORMER,
        PR_COMMENT_TRANSFORMER,
        COMPONENT_INFO_EXPORT_TRANSFORMER,
        COMPONENT_INFO_TRANSFORMER,
        MENTION_PILL_TRANSFORMER,
        ...(disabled ? [readOnlyCode] : []),
        ...TRANSFORMERS,
      ],
      [ATTACHMENT_TRANSFORMER, IMAGE_TRANSFORMER, disabled]
    );

    const initialValue = value && value.trim() !== '' ? value : undefined;
    const initialMountValuesRef = useRef({
      disabled,
      initialValue,
      allTransformers,
    });

    const initialConfig = useMemo(() => {
      const {
        disabled: mountDisabled,
        initialValue: mountValue,
        allTransformers: mountTransformers,
      } = initialMountValuesRef.current;

      return {
        namespace: 'md-wysiwyg',
        editable: !mountDisabled,
        editorState: mountValue
          ? () => {
              try {
                $convertFromMarkdownString(mountValue, mountTransformers);
              } catch (err) {
                console.error('Failed to parse initial markdown', err);
              }
            }
          : undefined,
        onError: console.error,
        theme: {
          paragraph: 'mb-1 last:mb-0',
          heading: {
            h1: 'mt-4 mb-2 text-2xl font-semibold',
            h2: 'mt-3 mb-2 text-xl font-semibold',
            h3: 'mt-3 mb-2 text-lg font-semibold',
            h4: 'mt-2 mb-1 text-base font-medium',
            h5: 'mt-2 mb-1 text-sm font-medium',
            h6: 'mt-2 mb-1 text-xs font-medium uppercase tracking-wide',
          },
          quote:
            'my-3 border-l-4 border-primary-foreground pl-4 text-muted-foreground',
          list: {
            ul: 'my-1 list-disc pl-6',
            ol: 'my-1 list-decimal pl-6',
            listitem: '',
            nested: {
              // Hide the structural wrapper marker Lexical adds for nested items.
              listitem: 'list-none pl-4',
            },
          },
          link: 'text-blue-600 dark:text-blue-400 underline underline-offset-2 cursor-pointer hover:text-blue-800 dark:hover:text-blue-300',
          text: {
            bold: 'font-semibold',
            italic: 'italic',
            underline: 'underline underline-offset-2',
            strikethrough: 'line-through',
            code: 'font-mono bg-muted bg-panel px-1 py-0.5 rounded',
          },
          code: 'block font-mono bg-secondary rounded-md px-3 py-2 my-2 whitespace-pre overflow-x-auto',
          codeHighlight: CODE_HIGHLIGHT_CLASSES,
          table: 'border-collapse my-2 w-full text-sm',
          tableRow: '',
          tableCell: 'border border-low px-3 py-2 text-left align-top',
          tableCellHeader:
            'bg-muted font-semibold border border-low px-3 py-2 text-left align-top',
        },
        nodes: [
          HeadingNode,
          QuoteNode,
          ListNode,
          ListItemNode,
          CodeNode,
          ReadOnlyCodeNode,
          CodeHighlightNode,
          LinkNode,
          ImageNode,
          AttachmentNode,
          PrCommentNode,
          ComponentInfoNode,
          MentionPillNode,
          TableNode,
          TableRowNode,
          TableCellNode,
        ],
      };
    }, [AttachmentNode, ImageNode]);

    // Memoized handlers for ContentEditable to prevent re-renders
    const handlePaste = useCallback(
      (event: React.ClipboardEvent) => {
        if (!onPasteFiles || disabled) return;

        const dt = event.clipboardData;
        if (!dt) return;

        const filesFromItems = Array.from(dt.items || [])
          .filter((item) => item.kind === 'file')
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);

        const clipboardFiles =
          filesFromItems.length > 0
            ? filesFromItems
            : Array.from(dt.files || []);

        const files: File[] = dedupeClipboardFiles(clipboardFiles);

        if (files.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          onPasteFiles(files);
        }
      },
      [onPasteFiles, disabled]
    );

    // Memoized placeholder element
    const placeholderElement = useMemo(
      () => (
        <div
          className={cn(
            'editor-placeholder absolute top-0 left-0 right-0 text-base text-secondary-foreground text-low pointer-events-none truncate',
            className
          )}
        >
          {placeholder}
        </div>
      ),
      [placeholder, className]
    );

    const editorContent = (
      <div className="wysiwyg text-base relative">
        <EditorWorkspaceContext.Provider value={workspaceId}>
          <SessionContext.Provider value={sessionId}>
            <LocalAttachmentsContext.Provider value={localAttachments ?? []}>
              <AttachmentOpenContext.Provider value={handleOpenAttachment}>
                <MentionFileOpenContext.Provider value={handleOpenMentionFile}>
                  <MentionCatalogContext.Provider value={mentionCatalogValue}>
                    <LexicalComposer initialConfig={initialConfig}>
                      <EditorRefPlugin editorRef={editorInstanceRef} />
                      <MarkdownSyncPlugin
                        value={value}
                        initialValue={initialValue}
                        onChange={onChange}
                        onEditorStateChange={onEditorStateChange}
                        editable={!disabled}
                        transformers={allTransformers}
                      />
                      {!disabled && !showStaticToolbar && <ToolbarPlugin />}

                      <div className="relative">
                        <RichTextPlugin
                          contentEditable={
                            <ContentEditable
                              className={cn('outline-none', className)}
                              aria-label={
                                disabled
                                  ? 'Markdown content'
                                  : 'Markdown editor'
                              }
                              onPasteCapture={handlePaste}
                            />
                          }
                          placeholder={placeholderElement}
                          ErrorBoundary={LexicalErrorBoundary}
                        />
                      </div>

                      {showStaticToolbar && (
                        <StaticToolbarPlugin
                          saveStatus={saveStatus}
                          extraActions={staticToolbarActions}
                          readOnly={disabled}
                          onRequestEdit={onRequestEdit}
                        />
                      )}

                      <MarkdownShortcutPlugin transformers={allTransformers} />
                      <ListPlugin />
                      <TablePlugin />
                      <CodeHighlightPlugin />
                      {disabled && <CodeCopyPlugin />}
                      {/* Only include editing plugins when not in read-only mode */}
                      {!disabled && (
                        <>
                          {autoFocus && <AutoFocusPlugin />}
                          <HistoryPlugin />
                          <CodeBlockEscapePlugin />
                          <InlineCodeBoundaryPlugin />
                          <PasteMarkdownPlugin transformers={allTransformers} />
                          <TypeaheadOpenProvider>
                            {composerPlugin}
                            <FileTagTypeaheadPlugin
                              repoIds={repoIds}
                              workspaceFiles={workspaceFileLookup?.files}
                              diffPaths={diffPaths}
                              preferredRepoId={preferredRepoId}
                              setPreferredRepoId={setFileSearchRepo}
                              listRecentRepos={listRecentRepos}
                              getRepoById={getRepoById}
                              chooseRepo={chooseRepo}
                              onCreateTag={handleCreateTag}
                              searchTagsAndFiles={searchFileTags}
                              plugins={mcpMentions}
                              skills={skillMentions}
                              memories={memoryMentions}
                            />
                            {executor && (
                              <SlashCommandTypeaheadPlugin
                                enabled={true}
                                commands={slashCommandsQuery.commands}
                                isInitialized={slashCommandsQuery.isInitialized}
                                isDiscovering={slashCommandsQuery.discovering}
                                onExecuteCommand={
                                  onCmdEnter
                                    ? handleExecuteSlashCommand
                                    : undefined
                                }
                              />
                            )}
                            <KeyboardCommandsPlugin
                              onCmdEnter={onCmdEnter}
                              onShiftCmdEnter={onShiftCmdEnter}
                              onChange={onChange}
                              transformers={allTransformers}
                              sendShortcut={sendShortcut}
                            />
                          </TypeaheadOpenProvider>
                          <ImageKeyboardPlugin isTargetNode={$isImageNode} />
                          <ComponentInfoKeyboardPlugin
                            isTargetNode={$isComponentInfoNode}
                          />
                          <MentionPillKeyboardPlugin />
                        </>
                      )}
                      {/* Link sanitization for read-only mode */}
                      {disabled && (
                        <ReadOnlyLinkPlugin
                          onOpenArtifact={({
                            issueId: artIssueId,
                            path,
                            lineStart,
                            lineEnd,
                          }) => {
                            if (workspaceId && !/\.html?$/i.test(path)) {
                              openInWorkbench(workspaceId, {
                                type: 'artifact',
                                issueId: artIssueId,
                                path,
                                lineStart,
                                lineEnd,
                              });
                              return;
                            }
                            void ArtifactPreviewDialog.show({
                              issueId: artIssueId,
                              path,
                            });
                          }}
                          onOpenWorkspaceFile={
                            workspaceId
                              ? ({ path, lineStart, lineEnd }) => {
                                  openInWorkbench(workspaceId, {
                                    type: 'file',
                                    path,
                                    sessionId,
                                    lineStart,
                                    lineEnd,
                                  });
                                }
                              : undefined
                          }
                        />
                      )}
                      {/* Clickable code for file paths in read-only mode */}
                      {disabled && findMatchingDiffPath && onCodeClick && (
                        <ClickableCodePlugin
                          findMatchingDiffPath={findMatchingDiffPath}
                          onCodeClick={onCodeClick}
                        />
                      )}
                    </LexicalComposer>
                  </MentionCatalogContext.Provider>
                </MentionFileOpenContext.Provider>
              </AttachmentOpenContext.Provider>
            </LocalAttachmentsContext.Provider>
          </SessionContext.Provider>
        </EditorWorkspaceContext.Provider>
      </div>
    );

    // Wrap with action buttons in read-only mode
    if (disabled && !hideActions) {
      return (
        <div className="relative group/editor">
          <div className="sticky top-0 right-2 z-10 pointer-events-none h-0">
            <div className="flex justify-end gap-1 opacity-0 group-hover/editor:opacity-100 group-focus-within/editor:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-150">
              {/* Copy button */}
              <Button
                type="button"
                aria-label={copied ? 'Copied!' : 'Copy as Markdown'}
                title={copied ? 'Copied!' : 'Copy as Markdown'}
                variant="icon"
                size="icon"
                onClick={handleCopy}
                className="pointer-events-auto p-2 bg-muted h-8 w-8"
              >
                {copied ? (
                  <Check className="w-4 h-4 text-success" />
                ) : (
                  <Clipboard className="w-4 h-4 text-muted-foreground" />
                )}
              </Button>
              {/* Edit button - only if onEdit provided */}
              {onEdit && (
                <Button
                  type="button"
                  aria-label={t('common:ui.edit')}
                  title={t('common:ui.edit')}
                  variant="icon"
                  size="icon"
                  onClick={onEdit}
                  className="pointer-events-auto p-2 bg-muted h-8 w-8"
                >
                  <Pencil className="w-4 h-4 text-muted-foreground" />
                </Button>
              )}
              {/* Delete button - only if onDelete provided */}
              {onDelete && (
                <Button
                  type="button"
                  aria-label={t('common:ui.delete')}
                  title={t('common:ui.delete')}
                  variant="icon"
                  size="icon"
                  onClick={onDelete}
                  className="pointer-events-auto p-2 bg-muted h-8 w-8"
                >
                  <Trash2 className="w-4 h-4 text-muted-foreground" />
                </Button>
              )}
            </div>
          </div>
          {editorContent}
        </div>
      );
    }

    return editorContent;
  }
);

export default memo(WYSIWYGEditor);
