import { PlanMockup, mockupTitle } from '@/shared/components/PlanMockup';
import { ImagePreviewError } from '@/shared/components/ImagePreviewError';
import { MediaPreview, type MediaKind } from '@/shared/components/MediaPreview';
import { mediaKind, previewText } from '@/shared/lib/mediaPreview';
import { usePlanAgent } from '@/shared/components/PlanAgent';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { InteractiveImageViewer } from '@vibe/ui/components/InteractiveImageViewer';
import {
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  ArrowsOutSimpleIcon,
  ArrowSquareOutIcon,
  AtIcon,
  CaretDownIcon,
  CaretUpIcon,
  CheckIcon,
  CheckCircleIcon,
  ClipboardTextIcon,
  CompassIcon,
  CopyIcon,
  CpuIcon,
  DownloadSimpleIcon,
  FileTextIcon,
  GlobeIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  PaperclipIcon,
  PencilSimpleIcon,
  ShieldCheckIcon,
  SpinnerIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
  WrenchIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import { WorkspaceFolderExplorer } from './WorkspaceFolderExplorer';
import {
  CodeViewBody,
  DiffViewBody,
  useDiffData,
} from '@vibe/ui/components/PierreConversationDiff';
import { PermissionPolicy, type Diff } from 'shared/types';
import {
  fileUrl,
  previewKind,
  ArtifactLightbox,
  formatJsonContent,
  size as formatBytes,
  type Artifact,
} from '@/shared/components/IssueArtifacts';
import { ArtifactPreviewDialog } from '@/shared/dialogs/wysiwyg/ArtifactPreviewDialog';
import { ImagePreviewDialog } from '@/shared/dialogs/wysiwyg/ImagePreviewDialog';
import {
  MarkdownPreview,
  type MarkdownResolvedCodeFile,
} from '@/shared/components/MarkdownPreview';
import { useTheme } from '@/shared/hooks/useTheme';
import { getActualTheme } from '@/shared/lib/theme';
import { getFileIcon } from '@/shared/lib/fileTypeIcon';
import { writeClipboardViaBridge } from '@/shared/lib/clipboard';
import { formatWorkspaceChatFileMention } from '@/shared/lib/workspaceChatMention';
import { workspaceFileImageUrl } from '@/shared/lib/imagePath';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { cn } from '@/shared/lib/utils';
import {
  useDiffs,
  useDiffStats,
  useWorkspaceDiffStore,
} from '@/shared/stores/useWorkspaceDiffStore';
import { useDiffViewMode } from '@/shared/stores/useDiffViewStore';
import {
  RIGHT_MAIN_PANEL_MODES,
  useWorkspacePanelState,
} from '@/shared/stores/useUiPreferencesStore';
import {
  isImageFileOrMime,
  openInWorkbench,
  useWorkbenchInspectorStore,
  type WorkbenchInspectorTab,
} from '@/shared/stores/useWorkbenchInspectorStore';
import {
  parseInlineCodeFileCandidate,
  resolveInlineCodeFileTarget,
  useWorkspaceFileIndex,
} from '@/shared/hooks/useWorkspaceFileIndex';
import {
  isCanonicalPrimaryPlanKey,
  useUniversalPlanStore,
} from '@/shared/stores/useUniversalPlanStore';
import { useApprovals } from '@/shared/hooks/useApprovals';
import {
  getPlanWorkflowMeta,
  isPlanArtifactPath,
} from '@/shared/lib/planWorkflow';
import { resolvePlanLifecycleStage } from '@/shared/lib/planLifecycle';
import { getLatestConfigFromProcesses } from '@/shared/lib/executor';
import { useWorkspaceExecution } from '@/shared/hooks/useWorkspaceExecution';
import { kanbanApi } from '@/shared/lib/api';
import { useOpenInEditor } from '@/shared/hooks/useOpenInEditor';
import { PlanChoices, usePlanChoices } from '@/shared/components/PlanChoices';
import { PlanReview } from '@/shared/components/PlanReview';
import { useWorkspaceRepo } from '@/shared/hooks/useWorkspaceRepo';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useWorkspacesContext } from '@/shared/hooks/useWorkspacesContext';

interface WorkspaceFileContentResponse {
  path: string;
  display_path: string;
  repo_name: string | null;
  mime: string;
  size_bytes: number;
  is_binary: boolean;
  truncated: boolean;
  content: string | null;
}

interface WorkbenchInspectorContainerProps {
  workspaceId: string;
  className?: string;
}

function findMatchingDiffForPath(diffs: Diff[], rawPath: string): Diff | null {
  const clean = rawPath.replace(/^file:\/\//, '').split(/[?#]/)[0] ?? rawPath;
  const exact = diffs.find((d) => d.newPath === clean || d.oldPath === clean);
  if (exact) return exact;

  const normalized = clean.replace(/^\/+/, '');
  for (const d of diffs) {
    const candidate = d.newPath ?? d.oldPath;
    if (!candidate) continue;
    if (
      candidate === normalized ||
      clean.endsWith('/' + candidate) ||
      candidate.endsWith('/' + normalized)
    ) {
      return d;
    }
  }
  return null;
}

function InlineImageViewer({
  workspaceId,
  tab,
}: {
  workspaceId: string;
  tab: WorkbenchInspectorTab;
}) {
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(
    null
  );
  const [attaching, setAttaching] = useState(false);
  const [attachedOk, setAttachedOk] = useState(false);

  const src =
    tab.imageUrl ??
    (tab.kind === 'artifact' && tab.issueId && tab.path
      ? fileUrl(tab.issueId, tab.path)
      : tab.path
        ? workspaceFileImageUrl(workspaceId, tab.path, tab.sessionId)
        : '');

  useEffect(() => {
    setDimensions(null);
    setAttachedOk(false);
  }, [src, tab.id]);

  const handleAttachToChat = async () => {
    if (!src || attaching) return;
    setAttaching(true);
    try {
      const response = await makeLocalApiRequest(src, { cache: 'no-store' });
      if (!response.ok) return;
      const blob = await response.blob();
      const filename = tab.title || `screenshot-${Date.now().toString(36)}.png`;
      const file = new File([blob], filename, {
        type: blob.type || tab.mime || 'image/png',
      });
      window.dispatchEvent(
        new CustomEvent('hivekanban:attach-chat-files', {
          detail: { workspaceId, files: [file] },
        })
      );
      setAttachedOk(true);
      window.setTimeout(() => setAttachedOk(false), 1800);
    } finally {
      setAttaching(false);
    }
  };

  const handleOpenFullscreen = () => {
    if (tab.kind === 'artifact' && tab.issueId && tab.path) {
      void ArtifactPreviewDialog.show({
        issueId: tab.issueId,
        path: tab.path,
      });
      return;
    }
    if (!src) return;
    void ImagePreviewDialog.show({
      imageUrl: src,
      altText: tab.title,
      fileName: tab.title,
      format: tab.mime?.split('/')[1]?.toUpperCase(),
      sizeBytes: tab.sizeBytes != null ? BigInt(tab.sizeBytes) : undefined,
    });
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-primary">
      <InteractiveImageViewer
        errorFallback={<ImagePreviewError src={src} />}
        src={src}
        alt={tab.title}
        toolbarLayout="top"
        onDimensionsChange={setDimensions}
        leftControls={
          <div className="flex min-w-0 items-center gap-2">
            <span className="max-w-[180px] truncate font-ibm-plex-mono font-medium text-high">
              {tab.title}
            </span>
            {(dimensions || tab.sizeBytes != null) && (
              <span className="hidden sm:inline-flex shrink-0 rounded border border-border bg-primary/70 px-1.5 py-0.5 text-[11px] text-low tabular-nums">
                {dimensions ? `${dimensions.w} × ${dimensions.h}` : ''}
                {dimensions && tab.sizeBytes ? ' · ' : ''}
                {tab.sizeBytes ? formatBytes(tab.sizeBytes) : ''}
              </span>
            )}
          </div>
        }
        rightControls={
          <div className="flex items-center gap-1">
            {src && (
              <button
                type="button"
                disabled={attaching}
                onClick={() => void handleAttachToChat()}
                title="Đính ảnh này vào ô nhập Chat cho Agent"
                className="inline-flex h-6 items-center gap-1 rounded-sm border border-sky-500/35 bg-sky-500/10 px-2 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/20 disabled:opacity-50"
              >
                {attaching ? (
                  <SpinnerIcon className="size-3.5 animate-spin" />
                ) : attachedOk ? (
                  <CheckIcon
                    className="size-3.5 text-emerald-400"
                    weight="bold"
                  />
                ) : (
                  <PaperclipIcon className="size-3.5" />
                )}
                <span>{attachedOk ? 'Đã đính kèm' : 'Đính vào Chat'}</span>
              </button>
            )}

            {src && (
              <a
                href={src}
                download={tab.title}
                aria-label="Tải xuống"
                title="Tải xuống"
                className="inline-flex h-6 w-6 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
              >
                <DownloadSimpleIcon className="size-3.5" />
              </a>
            )}

            <button
              type="button"
              onClick={handleOpenFullscreen}
              title="Phóng toàn màn hình"
              aria-label="Phóng toàn màn hình"
              className="inline-flex h-6 items-center gap-1 rounded-sm border border-border bg-primary px-1.5 text-xs text-low hover:text-normal transition-colors"
            >
              <ArrowsOutSimpleIcon className="size-3.5" />
            </button>
          </div>
        }
      />
    </div>
  );
}

const DISK_PLAN_CHIP_KEY = 'disk:plan.md';

function inspectorMediaKind(tab: WorkbenchInspectorTab) {
  if (tab.isPlanDoc || tab.inlineContent !== undefined) return null;
  if (tab.kind === 'file') return mediaKind(tab.path, tab.mime);
  if (tab.kind !== 'artifact') return null;
  const kind = previewKind({
    name: tab.path,
    mime: tab.mime || 'application/octet-stream',
  });
  if (kind === 'unsupported' && /\.(?:html?|svg|mdx)$/i.test(tab.path))
    return null;
  return kind === 'video' ||
    kind === 'audio' ||
    kind === 'pdf' ||
    kind === 'unsupported'
    ? kind
    : null;
}

function InlineMediaViewer({
  tab,
  workspaceId,
  kind,
}: {
  tab: WorkbenchInspectorTab;
  workspaceId: string;
  kind: MediaKind | 'unsupported';
}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const issueId = tab.kind === 'artifact' ? tab.issueId : undefined;
  const src = issueId
    ? fileUrl(issueId, tab.path)
    : workspaceFileImageUrl(workspaceId, tab.path, tab.sessionId);
  const name = tab.path.split(/[\\/]/).pop() || tab.title;
  const file: Artifact = {
    path: tab.path,
    name,
    mime: tab.mime ?? 'application/octet-stream',
    size: tab.sizeBytes ?? 0,
    execution_id: '',
    created_at: '',
  };
  const expand = () => {
    panel.current?.querySelector<HTMLMediaElement>('video,audio')?.pause();
    if (issueId) void ArtifactPreviewDialog.show({ issueId, path: tab.path });
    else setExpanded(true);
  };
  return (
    <div ref={panel} className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs text-normal">
        <span className="min-w-0 flex-1 truncate font-mono" title={tab.path}>
          {name}
        </span>
        {tab.sizeBytes != null && (
          <span className="text-low">{formatBytes(tab.sizeBytes)}</span>
        )}
        {src && (
          <a
            href={src}
            download={name}
            className="rounded border border-border p-1.5 hover:bg-secondary"
            aria-label="Tải xuống"
            title="Tải xuống"
          >
            <DownloadSimpleIcon className="size-3.5" />
          </a>
        )}
        {src && kind !== 'unsupported' && (
          <button
            ref={trigger}
            type="button"
            onClick={expand}
            className="rounded border border-border p-1.5 hover:bg-secondary"
            aria-label="Phóng toàn màn hình"
            title="Phóng toàn màn hình"
          >
            <ArrowsOutSimpleIcon className="size-3.5" />
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 text-normal">
        {kind === 'unsupported' ? (
          <p className="text-sm text-low">
            Không hỗ trợ xem trước loại tệp này. Dùng nút Tải xuống.
          </p>
        ) : (
          <MediaPreview key={src} src={src} name={name} kind={kind} />
        )}
      </div>
      {expanded && (
        <ArtifactLightbox
          issueId=""
          mediaUrl={src}
          selected={file}
          navigableFiles={[file]}
          setSelected={() => setExpanded(false)}
          returnFocus={trigger}
        />
      )}
    </div>
  );
}

function InlineArtifactDocViewer({
  workspaceId,
  tab,
}: {
  workspaceId: string;
  tab: WorkbenchInspectorTab;
}) {
  const { i18n } = useTranslation('common');
  const isVi = (i18n.resolvedLanguage ?? i18n.language ?? 'vi').startsWith(
    'vi'
  );
  const queryClient = useQueryClient();
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const updateTab = useWorkbenchInspectorStore((s) => s.updateInspectorTab);
  const { workspaces: remoteWorkspaces } = useWorkspacesContext();
  const workspaceFileLookup = useWorkspaceFileIndex(workspaceId);
  const { isAttemptRunning, processes } = useWorkspaceExecution(workspaceId);
  const diffStats = useDiffStats();
  const { openAuxiliaryTab } = useWorkspacePanelState(workspaceId);
  const executionSummary = useWorkbenchInspectorStore(
    (s) => s.planExecutionByWorkspace[workspaceId] ?? null
  );
  const [copied, setCopied] = useState(false);
  const [isStartingExecution, setIsStartingExecution] = useState(false);
  const [showInlineReplanBar, setShowInlineReplanBar] = useState(false);
  const [isSubmittingReplan, setIsSubmittingReplan] = useState(false);
  const [replanError, setReplanError] = useState<string | null>(null);
  const [showPlanApproveModal, setShowPlanApproveModal] = useState(false);
  const [showApproveOptions, setShowApproveOptions] = useState(false);
  const [clearApproveQueue, setClearApproveQueue] = useState(true);
  const [isApprovingInline, setIsApprovingInline] = useState(false);
  const [approveInlineError, setApproveInlineError] = useState<string | null>(
    null
  );
  const [isCaptainNoteExpanded, setIsCaptainNoteExpanded] = useState(false);

  useEffect(() => {
    if (isAttemptRunning && isStartingExecution) {
      setIsStartingExecution(false);
    }
  }, [isAttemptRunning, isStartingExecution]);

  useEffect(() => {
    if (!isStartingExecution) return;
    const timer = window.setTimeout(() => setIsStartingExecution(false), 4000);
    return () => window.clearTimeout(timer);
  }, [isStartingExecution]);

  const linkedIssueId = useMemo(() => {
    const match = remoteWorkspaces.find(
      (w) => w.local_workspace_id === workspaceId
    );
    return (
      match?.issue_id ?? (tab.issueId !== workspaceId ? tab.issueId : null)
    );
  }, [remoteWorkspaces, workspaceId, tab.issueId]);

  const issueId = tab.issueId ?? linkedIssueId ?? workspaceId;
  const docSubMode = tab.docSubMode ?? 'rendered';
  const isMarkdown = /\.md(?:own)?$/i.test(tab.path) || Boolean(tab.isPlanDoc);
  const isJsonLike = /\.(json|jsonl|ndjson)$/i.test(tab.path);
  const isPlanTab = Boolean(tab.isPlanDoc || isPlanArtifactPath(tab.path));

  const { data: artifactFiles = [] } = useQuery<Artifact[]>({
    queryKey: ['artifacts', issueId],
    queryFn: async () => {
      const response = await fetch(`/api/issues/${issueId}/artifacts`);
      if (!response.ok) return [];
      const body = await response.json();
      return body?.success && Array.isArray(body.data) ? body.data : [];
    },
    enabled: isPlanTab && Boolean(issueId),
    refetchInterval: 5000,
  });

  const { data: linkedIssue, isError: issueError } = useQuery({
    queryKey: ['issue', linkedIssueId],
    queryFn: () => kanbanApi.getIssue(linkedIssueId!),
    enabled: isPlanTab && Boolean(linkedIssueId),
  });

  const planWorkflow = useMemo(
    () => getPlanWorkflowMeta(linkedIssue?.extension_metadata),
    [linkedIssue?.extension_metadata]
  );

  const { data: planReviewPreflight } = useQuery({
    queryKey: [
      'plan-review',
      linkedIssueId,
      planWorkflow?.workspace,
      planWorkflow?.execution,
      planWorkflow?.revision,
    ],
    queryFn: () => kanbanApi.planReview(linkedIssueId!),
    enabled:
      isPlanTab &&
      Boolean(linkedIssueId) &&
      (planWorkflow?.status === 'awaiting_approval' ||
        planWorkflow?.status === 'captain_review'),
    refetchInterval: 5000,
  });

  useEffect(() => {
    setShowApproveOptions(false);
    setShowInlineReplanBar(false);
    setApproveInlineError(null);
    setReplanError(null);
  }, [linkedIssueId, planWorkflow?.execution, planWorkflow?.revision]);
  const decision = usePlanChoices(linkedIssueId, planReviewPreflight);
  const needsOptions = Boolean(
    decision.groups?.length ||
      decision.note.trim() ||
      (planReviewPreflight?.queued_count ?? 0) > 0
  );
  const htmlMockup = useMemo(
    () =>
      planWorkflow?.enabled
        ? null
        : (artifactFiles.find((f) => f.name === 'mockup.html') ?? null),
    [artifactFiles, planWorkflow?.enabled]
  );

  const matchedPlanArtifact = useMemo(() => {
    if (!isPlanTab) return null;
    return (
      artifactFiles.find((f) => f.path === tab.path) ??
      artifactFiles.find((f) => /(^|\/)plan\.md$/i.test(f.path)) ??
      artifactFiles.find((f) => isPlanArtifactPath(f.path)) ??
      null
    );
  }, [artifactFiles, isPlanTab, tab.path]);

  const effectiveArtifactPath = matchedPlanArtifact?.path ?? tab.path;
  const displayArtifactPath = useMemo(() => {
    const stripped = effectiveArtifactPath.replace(/^[0-9a-f-]{36}\//i, '');
    return stripped || effectiveArtifactPath;
  }, [effectiveArtifactPath]);
  const hasDiskFile = isPlanTab
    ? Boolean(matchedPlanArtifact)
    : !tab.inlineContent || artifactFiles.some((f) => f.path === tab.path);

  const {
    data: fetchedContent,
    isLoading,
    error,
  } = useQuery<string>({
    queryKey: ['workbench-artifact-text', issueId, effectiveArtifactPath],
    queryFn: async ({ signal }) => {
      const response = await fetch(fileUrl(issueId, effectiveArtifactPath), {
        signal,
        cache: 'no-store',
      });
      return previewText(response);
    },
    enabled: Boolean(issueId && effectiveArtifactPath && hasDiskFile),
  });

  const milestones = useMemo(
    () => (planWorkflow?.enabled ? [] : (tab.planMilestones ?? [])),
    [tab.planMilestones, planWorkflow?.enabled]
  );
  const activeMilestone = useMemo(() => {
    if (milestones.length === 0) return null;
    if (tab.activeMilestoneKey === DISK_PLAN_CHIP_KEY) {
      return milestones[milestones.length - 1] ?? null;
    }
    return (
      milestones.find((m) => m.key === tab.activeMilestoneKey) ??
      milestones[milestones.length - 1] ??
      null
    );
  }, [milestones, tab.activeMilestoneKey]);

  const isViewingHistoricalMilestone =
    milestones.length > 1 &&
    Boolean(
      tab.activeMilestoneKey &&
        tab.activeMilestoneKey !== DISK_PLAN_CHIP_KEY &&
        activeMilestone
    ) &&
    (!hasDiskFile ||
      activeMilestone?.semanticKind === 'enter_cadence' ||
      activeMilestone?.semanticKind === 'enter_replan' ||
      activeMilestone?.key !== milestones[milestones.length - 1]?.key);

  const content = isViewingHistoricalMilestone
    ? (activeMilestone?.markdown ?? fetchedContent ?? tab.inlineContent ?? null)
    : (fetchedContent ??
      activeMilestone?.markdown ??
      tab.inlineContent ??
      null);

  const planKey = `artifact:${issueId}:${effectiveArtifactPath}`;
  const workspacePlanKey = `artifact:${workspaceId}:${effectiveArtifactPath}`;
  const approvedPlanKeys = useUniversalPlanStore(
    (s) => s.approvedPlanKeysByWorkspace[workspaceId]
  );
  const isPlanApprovedLocally = useMemo(() => {
    const keys = approvedPlanKeys ?? [];
    if (keys.includes(planKey) || keys.includes(workspacePlanKey)) {
      return true;
    }
    return (
      (isCanonicalPrimaryPlanKey(planKey) ||
        isCanonicalPrimaryPlanKey(workspacePlanKey)) &&
      keys.some(isCanonicalPrimaryPlanKey)
    );
  }, [approvedPlanKeys, planKey, workspacePlanKey]);
  const { getPendingById } = useApprovals();
  const isStoredWorkspacePlanMode = useUniversalPlanStore((s) =>
    Boolean(s.planModeByWorkspace[workspaceId])
  );
  const latestProcessConfig = useMemo(
    () => getLatestConfigFromProcesses(processes),
    [processes]
  );
  const isWorkspacePlanModeActive =
    isStoredWorkspacePlanMode ||
    latestProcessConfig?.permission_policy === PermissionPolicy.PLAN ||
    latestProcessConfig?.variant === 'PLAN';
  const {
    agent,
    selector,
    label: agentLabel,
    policy: selectedExecutionPolicy,
    policySelector,
  } = usePlanAgent(planReviewPreflight);

  const effectiveSemanticKind = activeMilestone?.semanticKind;
  const isInternalHandoff =
    effectiveSemanticKind != null
      ? effectiveSemanticKind !== 'exit_approval'
      : tab.planStatus === 'handed_off';
  const isHandedOff = isInternalHandoff && !isPlanApprovedLocally;
  const isPendingToolApproval =
    activeMilestone?.status.status === 'pending_approval' ||
    Boolean(tab.planApprovalId && getPendingById(tab.planApprovalId));
  const isPlanApproved = planWorkflow
    ? planWorkflow.status === 'approved'
    : tab.planStatus === 'approved' || isPlanApprovedLocally;
  const lifecycleStage = resolvePlanLifecycleStage({
    isAttemptRunning,
    isStartingExecution,
    isInternalHandoff,
    isPendingToolApproval,
    isPlanApproved,
    planWorkflowStatus: planWorkflow?.status ?? null,
    isWorkspacePlanModeActive,
    tabPlanStatus: tab.planStatus ?? null,
    diffFilesChanged: diffStats.files_changed,
    executionSummary,
  });
  const isFinishingPlanTurn = isAttemptRunning && !isPendingToolApproval;
  const qaArtifactsCount = useMemo(
    () => artifactFiles.filter((f) => f.path !== effectiveArtifactPath).length,
    [artifactFiles, effectiveArtifactPath]
  );
  const totalSteps = executionSummary?.totalSteps ?? 0;
  const completedSteps = executionSummary?.completedSteps ?? 0;

  const displayedText = useMemo(() => {
    if (content == null) return '';
    if (isJsonLike && docSubMode === 'rendered') {
      return formatJsonContent(tab.title, content);
    }
    return content;
  }, [content, docSubMode, isJsonLike, tab.title]);

  const handleCopy = async () => {
    if (!displayedText) return;
    await writeClipboardViaBridge(displayedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const handleCommentSection = useCallback(
    (heading: string) => {
      if (
        planWorkflow?.enabled &&
        (planWorkflow.status === 'awaiting_approval' ||
          planWorkflow.status === 'captain_review') &&
        linkedIssueId
      ) {
        setShowApproveOptions(false);
        setShowInlineReplanBar(true);
        const prev = decision.note;
        decision.setNote(
          prev.trim()
            ? `${prev.trimEnd()}\n- Mục "${heading}": `
            : `Mục "${heading}": `
        );
        return;
      }
      window.dispatchEvent(
        new CustomEvent('hivekanban:insert-chat-markdown', {
          detail: {
            workspaceId,
            markdown: `> Góp ý mục "${heading}":\n`,
          },
        })
      );
    },
    [
      decision,
      linkedIssueId,
      planWorkflow?.enabled,
      planWorkflow?.status,
      workspaceId,
    ]
  );

  const handleRequestRevision = useCallback(() => {
    if (
      planWorkflow?.enabled &&
      (planWorkflow.status === 'awaiting_approval' ||
        planWorkflow.status === 'captain_review') &&
      linkedIssueId
    ) {
      setReplanError(null);
      setShowApproveOptions(false);
      setShowInlineReplanBar((prev) => !prev);
      return;
    }
    window.dispatchEvent(
      new CustomEvent('hivekanban:insert-chat-markdown', {
        detail: {
          workspaceId,
          markdown: 'Hãy chỉnh lại Plan ở điểm sau:\n- ',
        },
      })
    );
  }, [linkedIssueId, planWorkflow?.enabled, planWorkflow?.status, workspaceId]);

  const handleSubmitInlineReplan = useCallback(async () => {
    if (!linkedIssueId || isSubmittingReplan || !planReviewPreflight) return;
    setIsSubmittingReplan(true);
    setReplanError(null);
    try {
      const currentReview = planReviewPreflight;
      await kanbanApi.decidePlan(linkedIssueId, {
        snapshot: currentReview.snapshot,
        action: 'replan',
        note: decision.note,
        selections: decision.selections,
      });
      if (currentReview.snapshot.workspace) {
        useUniversalPlanStore
          .getState()
          .setPlanMode(currentReview.snapshot.workspace, true);
      }
      setShowInlineReplanBar(false);
      decision.clear();
      for (const key of [
        ['issue', linkedIssueId],
        ['issues'],
        ['plan-runs'],
        ['plan-review', linkedIssueId],
        ['artifacts', linkedIssueId],
        ['workbench-artifact-text', linkedIssueId],
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    } catch (e) {
      setReplanError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSubmittingReplan(false);
    }
  }, [
    isSubmittingReplan,
    linkedIssueId,
    queryClient,
    decision,
    planReviewPreflight,
  ]);

  const handleApproveAndExecute = useCallback(async () => {
    if (
      planWorkflow?.enabled &&
      (planWorkflow.status === 'awaiting_approval' ||
        planWorkflow.status === 'captain_review') &&
      linkedIssueId
    ) {
      const preflight = planReviewPreflight;
      const checkoutState = preflight?.checkout?.state;
      const hasReadySnapshot =
        Boolean(preflight?.snapshot?.revision) &&
        (!checkoutState || checkoutState === 'ready');
      if (!preflight || !hasReadySnapshot) {
        setShowPlanApproveModal(true);
        return;
      }
      if ((needsOptions && !showApproveOptions) || decision.missing) {
        setShowInlineReplanBar(false);
        setShowApproveOptions(true);
        return;
      }
      if (isApprovingInline) return;
      setIsApprovingInline(true);
      setIsStartingExecution(true);
      setApproveInlineError(null);
      try {
        await kanbanApi.decidePlan(linkedIssueId, {
          snapshot: preflight.snapshot,
          action: 'approve',
          note: decision.note,
          selections: decision.selections,
          execution_policy: selectedExecutionPolicy,
          execution_agent: agent,
          ...(clearApproveQueue && (preflight.queued_count ?? 0) > 0
            ? { clear_queue: true, queued_ids: preflight.queued_ids }
            : {}),
        });
        const targetWs = preflight.snapshot.workspace || workspaceId;
        if (targetWs) {
          useUniversalPlanStore.getState().setPlanMode(targetWs, false);
          window.dispatchEvent(
            new CustomEvent('hivekanban:plan-decision-applied', {
              detail: {
                workspaceId: targetWs,
                action: 'approve',
                executionPolicy: selectedExecutionPolicy,
              },
            })
          );
        }
        setShowApproveOptions(false);
        decision.clear();
        for (const key of [
          ['issue', linkedIssueId],
          ['issues'],
          ['plan-runs'],
          ['plan-review', linkedIssueId],
          ['artifacts', linkedIssueId],
          ['workbench-artifact-text', linkedIssueId],
        ]) {
          void queryClient.invalidateQueries({ queryKey: key });
        }
      } catch (e) {
        setApproveInlineError(e instanceof Error ? e.message : String(e));
        setIsStartingExecution(false);
      } finally {
        setIsApprovingInline(false);
      }
      return;
    }
    setIsStartingExecution(true);
    window.dispatchEvent(
      new CustomEvent('hivekanban:approve-and-execute-plan', {
        detail: {
          workspaceId,
          mode: 'approve',
          planKey,
          planPath: effectiveArtifactPath,
          hasMockup: Boolean(htmlMockup),
          isInlinePlan: Boolean(!hasDiskFile && tab.inlineContent),
          approvalId: tab.planApprovalId,
          executionProcessId: tab.planExecutionProcessId,
        },
      })
    );
  }, [
    decision,
    needsOptions,
    clearApproveQueue,
    effectiveArtifactPath,
    hasDiskFile,
    htmlMockup,
    isApprovingInline,
    linkedIssueId,
    planKey,
    planReviewPreflight,
    planWorkflow?.enabled,
    planWorkflow?.status,
    queryClient,
    selectedExecutionPolicy,
    agent,
    showApproveOptions,
    tab.inlineContent,
    tab.planApprovalId,
    tab.planExecutionProcessId,
    workspaceId,
  ]);

  const handleContinueInterruptedPlan = useCallback(() => {
    setIsStartingExecution(true);
    window.dispatchEvent(
      new CustomEvent('hivekanban:approve-and-execute-plan', {
        detail: {
          workspaceId,
          mode: 'continue_interrupted',
          planKey,
          planPath: effectiveArtifactPath,
          hasMockup: Boolean(htmlMockup),
          isInlinePlan: Boolean(!hasDiskFile && tab.inlineContent),
        },
      })
    );
  }, [
    effectiveArtifactPath,
    hasDiskFile,
    htmlMockup,
    planKey,
    tab.inlineContent,
    workspaceId,
  ]);

  const resolveCodeFile = useCallback(
    (rawText: string): MarkdownResolvedCodeFile | null => {
      const diffPaths = useWorkspaceDiffStore.getState().diffPaths;
      const target = resolveInlineCodeFileTarget(rawText, {
        findMatchingDiffPath: (p) => (diffPaths.has(p) ? p : null),
        lookup: workspaceFileLookup,
      });
      if (!target) return null;
      const parsed = parseInlineCodeFileCandidate(target);
      return {
        path: parsed?.path ?? target,
        lineStart: parsed?.lineStart,
      };
    },
    [workspaceFileLookup]
  );

  const handleOpenCodeFile = useCallback(
    (target: MarkdownResolvedCodeFile) => {
      openInWorkbench(workspaceId, {
        type: 'file',
        path: target.path,
        lineStart: target.lineStart,
        sessionId: tab.sessionId,
      });
    },
    [tab.sessionId, workspaceId]
  );

  if (isPlanTab && linkedIssueId && (!linkedIssue || issueError))
    return (
      <div className="p-3 text-low">
        {issueError
          ? 'Không tải được trạng thái kế hoạch'
          : 'Đang tải kế hoạch…'}
      </div>
    );
  if (
    isPlanTab &&
    linkedIssueId &&
    planWorkflow?.enabled &&
    (planWorkflow.status !== 'approved' || tab.planVersion != null)
  ) {
    return (
      <PlanReview
        key={linkedIssueId + ':' + tab.planVersion}
        inline
        openInitially
        initialVersion={tab.planVersion}
        onOpenMockup={(mockup) =>
          useWorkbenchInspectorStore.getState().openInspectorTab(workspaceId, {
            id: JSON.stringify([
              'plan-mockup',
              linkedIssueId,
              mockup.version,
              mockup.revision,
            ]),
            kind: 'plan_mockup',
            issueId: linkedIssueId,
            path: 'mockup.html',
            title: mockupTitle(mockup),
            mockup,
          })
        }
        issue={linkedIssueId}
        label={linkedIssue?.simple_id ?? 'Plan'}
        title={linkedIssue?.title}
        workspaceId={workspaceId}
        vi={isVi}
        links={{ resolveCodeFile, onOpenCodeFile: handleOpenCodeFile }}
      />
    );
  }
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-primary">
      {isPlanTab && planWorkflow?.status === 'approved' && (
        <button
          className="text-xs text-low p-2"
          onClick={() => setShowPlanApproveModal(true)}
        >
          {isVi ? 'Xem lịch sử kế hoạch' : 'Plan history'}
        </button>
      )}
      {isPlanTab && (
        <div
          className={cn(
            'flex flex-col border-b border-border text-xs shrink-0',
            lifecycleStage === 'awaiting_approval'
              ? 'bg-gradient-to-r from-amber-500/15 via-secondary/60 to-secondary/40'
              : lifecycleStage === 'captain_review'
                ? 'bg-gradient-to-r from-indigo-500/15 via-secondary/60 to-secondary/40'
                : lifecycleStage === 'running'
                  ? 'bg-gradient-to-r from-sky-500/15 via-secondary/60 to-secondary/40'
                  : lifecycleStage === 'stopped'
                    ? 'bg-gradient-to-r from-orange-500/20 via-secondary/60 to-secondary/40'
                    : activeMilestone?.semanticKind === 'enter_cadence'
                      ? 'bg-gradient-to-r from-indigo-500/15 via-secondary/60 to-secondary/40'
                      : activeMilestone?.semanticKind === 'enter_replan'
                        ? 'bg-gradient-to-r from-amber-500/20 via-secondary/60 to-secondary/40'
                        : 'bg-gradient-to-r from-emerald-500/15 via-secondary/60 to-secondary/40'
          )}
        >
          {milestones.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-background/40 px-3 py-2">
              {hasDiskFile && (
                <button
                  type="button"
                  onClick={() =>
                    updateTab(workspaceId, tab.id, {
                      activeMilestoneKey: DISK_PLAN_CHIP_KEY,
                    })
                  }
                  className={cn(
                    'rounded px-2 py-1 text-[11px] border transition-colors',
                    !tab.activeMilestoneKey ||
                      tab.activeMilestoneKey === DISK_PLAN_CHIP_KEY
                      ? 'border-brand/60 bg-brand/15 text-high font-semibold'
                      : 'border-border bg-primary/70 text-low hover:text-high'
                  )}
                >
                  📄 plan.md
                </button>
              )}
              {milestones.map((m) => {
                const isSelected = isViewingHistoricalMilestone
                  ? activeMilestone?.key === m.key
                  : !hasDiskFile && activeMilestone?.key === m.key;
                const activeTone =
                  m.semanticKind === 'enter_cadence'
                    ? 'border-indigo-400/60 bg-indigo-500/20 text-indigo-200 font-semibold'
                    : m.semanticKind === 'enter_replan'
                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 font-semibold'
                      : m.semanticKind === 'exit_resume'
                        ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 font-semibold'
                        : m.semanticKind === 'exit_handoff'
                          ? 'border-sky-400/60 bg-sky-500/20 text-sky-200 font-semibold'
                          : 'border-brand/60 bg-brand/15 text-high font-semibold';
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() =>
                      updateTab(workspaceId, tab.id, {
                        activeMilestoneKey: m.key,
                      })
                    }
                    className={cn(
                      'rounded px-2 py-1 text-[11px] border transition-colors',
                      isSelected
                        ? activeTone
                        : 'border-border bg-primary/70 text-low hover:text-high'
                    )}
                  >
                    {m.chipLabel}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex flex-col gap-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {lifecycleStage === 'awaiting_approval' ? (
                  <>
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                      🟡 Chờ duyệt Plan
                    </span>
                    {planReviewPreflight?.checkout?.state === 'ready' && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        🟢 Worktree sạch
                      </span>
                    )}
                    {planReviewPreflight?.checkout &&
                      planReviewPreflight.checkout.state !== 'ready' && (
                        <button
                          type="button"
                          onClick={() => setShowPlanApproveModal(true)}
                          className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          ⚠️ Kiểm tra Git
                        </button>
                      )}
                  </>
                ) : lifecycleStage === 'captain_review' ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/45 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
                    🟣 Captain đang rà Plan ({planWorkflow?.captain_rounds ?? 0}
                    /2)
                  </span>
                ) : lifecycleStage === 'running' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/45 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-sky-200">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-sky-300 motion-safe:animate-pulse"
                    />
                    <span>
                      {totalSteps > 0
                        ? `Đang triển khai · ${completedSteps}/${totalSteps} bước`
                        : 'Đang triển khai theo Plan…'}
                    </span>
                  </span>
                ) : lifecycleStage === 'unverified' ? (
                  <span className="text-sm text-low">
                    Đã duyệt · Chưa xác nhận triển khai
                  </span>
                ) : lifecycleStage === 'stopped' ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-orange-500/45 bg-orange-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-orange-200">
                    {totalSteps > 0
                      ? `🟠 Đã dừng giữa chừng · ${completedSteps}/${totalSteps} bước`
                      : '🟠 Đã dừng giữa chừng'}
                  </span>
                ) : activeMilestone?.semanticKind === 'enter_cadence' ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/45 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
                      <ArrowsLeftRightIcon className="size-3.5" />
                      <span>{activeMilestone.directionLabel}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      ✓ Đã hoàn tất phiên
                    </span>
                  </>
                ) : activeMilestone?.semanticKind === 'enter_replan' ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                      <WarningCircleIcon className="size-3.5" />
                      <span>{activeMilestone.directionLabel}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      ✓ Đã hoàn tất phiên
                    </span>
                  </>
                ) : activeMilestone?.semanticKind === 'enter_simple' ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-primary px-2.5 py-0.5 text-[11px] font-semibold text-normal">
                      <CompassIcon className="size-3.5 text-amber-300" />
                      <span>{activeMilestone.directionLabel}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      ✓ Đã hoàn tất phiên
                    </span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                    <CheckCircleIcon className="size-3.5" weight="fill" />
                    <span>
                      {isHandedOff
                        ? '✅ Đã hoàn tất thực thi · Hồ sơ điều phối'
                        : '✅ Đã triển khai xong'}
                    </span>
                  </span>
                )}

                {htmlMockup && (
                  <div className="inline-flex items-center rounded border border-border bg-primary p-0.5">
                    <span className="rounded-sm bg-secondary px-2 py-0.5 text-[11px] font-medium text-high">
                      📄 Bản Plan
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        openInWorkbench(workspaceId, {
                          type: 'artifact',
                          issueId,
                          path: htmlMockup.path,
                          name: htmlMockup.name,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/15 transition-colors"
                    >
                      <GlobeIcon className="size-3" />
                      <span>Xem Live Mockup</span>
                    </button>
                  </div>
                )}
              </div>

              {activeMilestone &&
              (isViewingHistoricalMilestone || !hasDiskFile) ? (
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-xs font-semibold text-high">
                    {activeMilestone.title}
                  </span>
                  <span className="font-ibm-plex-mono text-[10px] text-low">
                    ({activeMilestone.toolName})
                  </span>
                </div>
              ) : lifecycleStage === 'completed' ? (
                <div className="text-[11px] text-low">
                  Bản kế hoạch đã duyệt &amp; thực thi xong (Chỉ đọc để nghiệm
                  thu)
                </div>
              ) : lifecycleStage === 'unverified' ? (
                <div className="text-xs text-low">
                  Chưa có bằng chứng sửa mã nguồn sau khi duyệt.
                </div>
              ) : lifecycleStage === 'stopped' ? (
                <div className="text-[11px] text-low">
                  Phiên thực thi bị dừng trước khi hoàn tất — có thể tiếp tục
                  phần còn dở
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {(lifecycleStage === 'awaiting_approval' ||
                lifecycleStage === 'captain_review') && (
                <>
                  <button
                    type="button"
                    disabled={isSubmittingReplan || isApprovingInline}
                    onClick={handleRequestRevision}
                    className="inline-flex h-7 items-center gap-1 rounded border border-border bg-primary px-2.5 text-[11px] font-medium text-normal hover:text-high transition-colors"
                  >
                    <PencilSimpleIcon className="size-3.5" />
                    <span>Yêu cầu chỉnh Plan</span>
                  </button>
                  {lifecycleStage === 'awaiting_approval' &&
                    planWorkflow?.captain_note_kind !== 'watchdog_fallback' &&
                    planWorkflow?.captain_note_kind !==
                      'max_rounds_reached' && (
                      <div className="inline-flex items-center">
                        <button
                          type="button"
                          disabled={
                            !tab.planApprovalId ||
                            isViewingHistoricalMilestone ||
                            isFinishingPlanTurn ||
                            isStartingExecution ||
                            isApprovingInline ||
                            isSubmittingReplan ||
                            (showApproveOptions && decision.missing)
                          }
                          onClick={() => void handleApproveAndExecute()}
                          className={cn(
                            'inline-flex h-7 items-center gap-1 border border-emerald-500/50 bg-emerald-500/20 px-2.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
                            planWorkflow?.enabled && linkedIssueId
                              ? 'rounded-l border-r-0'
                              : 'rounded'
                          )}
                        >
                          <CheckIcon className="size-3.5" weight="bold" />
                          <span>
                            {isFinishingPlanTurn
                              ? 'Đang kết thúc lượt lập kế hoạch…'
                              : isApprovingInline
                                ? 'Đang duyệt & chạy…'
                                : needsOptions &&
                                    !showApproveOptions &&
                                    planWorkflow?.enabled
                                  ? isVi
                                    ? 'Xem lựa chọn & duyệt'
                                    : 'Review options'
                                  : planWorkflow?.enabled
                                    ? !selectedExecutionPolicy
                                      ? `Duyệt & Chạy ${agentLabel ?? ''} (DEFAULT)`
                                      : selectedExecutionPolicy ===
                                          PermissionPolicy.AUTO
                                        ? `Duyệt & Chạy ${agentLabel ?? ''} (Auto)`
                                        : `Duyệt & Chạy ${agentLabel ?? ''} (Hỏi quyền)`
                                    : '✅ Duyệt & Thực thi ngay'}
                          </span>
                        </button>
                        {planWorkflow?.enabled && linkedIssueId && (
                          <button
                            type="button"
                            disabled={isApprovingInline || isSubmittingReplan}
                            onClick={() => {
                              setShowInlineReplanBar(false);
                              setShowApproveOptions((prev) => !prev);
                            }}
                            title="Tuỳ chọn chế độ chạy & ghi chú khi duyệt"
                            className="inline-flex h-7 items-center justify-center rounded-r border border-emerald-500/50 bg-emerald-500/15 px-1.5 text-[11px] text-emerald-200 hover:bg-emerald-500/30 transition-colors"
                          >
                            {showApproveOptions ? (
                              <CaretUpIcon className="size-3" />
                            ) : (
                              <CaretDownIcon className="size-3" />
                            )}
                          </button>
                        )}
                      </div>
                    )}
                </>
              )}

              {lifecycleStage === 'running' &&
                executionSummary?.activeStepTitle &&
                (executionSummary.todosPayload ? (
                  <button
                    type="button"
                    onClick={() =>
                      openInWorkbench(workspaceId, {
                        type: 'todos',
                        payload: executionSummary.todosPayload!,
                      })
                    }
                    className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
                  >
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-sky-300 motion-safe:animate-pulse"
                    />
                    <span className="truncate">
                      {executionSummary.activeStepTitle}
                    </span>
                  </button>
                ) : (
                  <span className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-200">
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-sky-300 motion-safe:animate-pulse"
                    />
                    <span className="truncate">
                      {executionSummary.activeStepTitle}
                    </span>
                  </span>
                ))}

              {lifecycleStage === 'completed' && (
                <>
                  {totalSteps > 0 &&
                    (executionSummary?.todosPayload ? (
                      <button
                        type="button"
                        onClick={() =>
                          openInWorkbench(workspaceId, {
                            type: 'todos',
                            payload: executionSummary.todosPayload!,
                          })
                        }
                        className="inline-flex h-7 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 transition-colors"
                      >
                        <ListChecksIcon className="size-3.5" />
                        <span>
                          {completedSteps}/{totalSteps} bước
                        </span>
                      </button>
                    ) : (
                      <span className="inline-flex h-7 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-300">
                        <ListChecksIcon className="size-3.5" />
                        <span>
                          {completedSteps}/{totalSteps} bước
                        </span>
                      </span>
                    ))}

                  {diffStats.files_changed > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.CHANGES)
                      }
                      className="inline-flex h-7 items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition-colors"
                    >
                      <ArrowsLeftRightIcon className="size-3.5" />
                      <span className="font-ibm-plex-mono">
                        {diffStats.files_changed} file (+{diffStats.lines_added}{' '}
                        -{diffStats.lines_removed})
                      </span>
                    </button>
                  )}

                  {qaArtifactsCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.ARTIFACTS)
                      }
                      className="inline-flex h-7 items-center gap-1 rounded border border-purple-400/40 bg-purple-500/15 px-2.5 text-[11px] font-medium text-purple-200 hover:bg-purple-500/25 transition-colors"
                    >
                      <PaperclipIcon className="size-3.5" />
                      <span>Artifacts ({qaArtifactsCount})</span>
                    </button>
                  )}
                </>
              )}

              {lifecycleStage === 'stopped' && (
                <>
                  {diffStats.files_changed > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.CHANGES)
                      }
                      className="inline-flex h-7 items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
                    >
                      <ArrowsLeftRightIcon className="size-3.5" />
                      <span>Xem {diffStats.files_changed} file đã đổi</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleContinueInterruptedPlan}
                    className="inline-flex h-7 items-center gap-1 rounded border border-orange-500/50 bg-orange-500/20 px-2.5 text-[11px] font-semibold text-orange-200 hover:bg-orange-500/30 transition-colors"
                  >
                    <ArrowsClockwiseIcon className="size-3.5" />
                    <span>Tiếp tục phần còn dở</span>
                  </button>
                </>
              )}
            </div>
          </div>
          {showApproveOptions &&
            lifecycleStage === 'awaiting_approval' &&
            planWorkflow?.enabled &&
            linkedIssueId && (
              <div className="max-h-[40vh] overflow-y-auto border-t border-border/70 bg-background/60 px-3 py-2.5 space-y-2 text-xs">
                {selector(isVi)}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-high">
                    {isVi
                      ? 'Chế độ chạy code sau khi duyệt:'
                      : 'Execution mode after approval:'}
                  </span>
                  {policySelector(true)}
                </div>
                {(planReviewPreflight?.queued_count ?? 0) > 0 && (
                  <label className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-100 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearApproveQueue}
                      onChange={(e) => setClearApproveQueue(e.target.checked)}
                      className="accent-amber-400"
                    />
                    <span>
                      Xoá {planReviewPreflight?.queued_count} tin nhắn đang chờ
                      trong hàng đợi trước khi chuyển chế độ
                    </span>
                  </label>
                )}
                <PlanChoices
                  decision={decision}
                  vi={isVi}
                  disabled={isApprovingInline}
                />
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <textarea
                    rows={2}
                    disabled={isApprovingInline || !planReviewPreflight}
                    maxLength={4000}
                    value={decision.note}
                    onChange={(e) => decision.setNote(e.target.value)}
                    placeholder={
                      isVi
                        ? 'Ghi chú chỉ đạo thực thi (tuỳ chọn)...'
                        : 'Implementation note (optional)...'
                    }
                    className="flex-1 rounded border border-border bg-primary px-2.5 py-1.5 text-xs text-high placeholder:text-low focus:border-brand focus:outline-none resize-y"
                  />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowPlanApproveModal(true)}
                      className="rounded border border-border bg-secondary px-2.5 py-1.5 text-[11px] text-normal hover:text-high"
                    >
                      Mở hộp chi tiết
                    </button>
                    <button
                      type="button"
                      disabled={
                        isApprovingInline ||
                        decision.missing ||
                        !planReviewPreflight
                      }
                      onClick={() => void handleApproveAndExecute()}
                      className="rounded bg-brand px-3 py-1.5 text-[11px] font-semibold text-on-brand hover:bg-brand-hover disabled:opacity-50"
                    >
                      {isApprovingInline ? 'Đang chạy…' : 'Xác nhận chạy'}
                    </button>
                  </div>
                </div>
                {approveInlineError && (
                  <p role="alert" className="text-xs text-error">
                    {approveInlineError}
                  </p>
                )}
              </div>
            )}
          {planWorkflow?.captain_note &&
            (lifecycleStage === 'awaiting_approval' ||
            lifecycleStage === 'captain_review' ||
            isCaptainNoteExpanded ? (
              <div
                className={cn(
                  'border-t border-border/60 px-3 py-2 space-y-1 text-xs',
                  planWorkflow.captain_note_kind === 'endorsed'
                    ? 'bg-emerald-500/10 text-emerald-100'
                    : 'bg-indigo-500/10 text-indigo-100'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <ShieldCheckIcon className="size-3.5 shrink-0" />
                    <span>
                      {planWorkflow.captain_note_kind === 'endorsed'
                        ? 'Captain đã rà & trình bạn duyệt'
                        : 'Ghi chú từ Captain'}
                    </span>
                  </span>
                  {lifecycleStage !== 'awaiting_approval' &&
                    lifecycleStage !== 'captain_review' && (
                      <button
                        type="button"
                        onClick={() => setIsCaptainNoteExpanded(false)}
                        className="inline-flex items-center gap-0.5 text-[11px] text-low hover:text-high"
                      >
                        <span>Thu gọn</span>
                        <CaretUpIcon className="size-3" />
                      </button>
                    )}
                </div>
                <div className="text-[11px] leading-relaxed [&_p]:m-0">
                  <MarkdownPreview
                    content={planWorkflow.captain_note}
                    theme={actualTheme}
                  />
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsCaptainNoteExpanded(true)}
                className="w-full text-left border-t border-border/60 bg-emerald-500/5 px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-emerald-500/10 transition-colors"
              >
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-emerald-300">
                    {planWorkflow.captain_note_kind === 'endorsed'
                      ? 'Captain đã rà'
                      : 'Ghi chú rà soát'}
                  </span>{' '}
                  <span className="text-low">{planWorkflow.captain_note}</span>
                </span>
                <span className="inline-flex items-center gap-0.5 text-low shrink-0">
                  <span>Xem</span>
                  <CaretDownIcon className="size-3" />
                </span>
              </button>
            ))}
          {showInlineReplanBar &&
            (lifecycleStage === 'awaiting_approval' ||
              lifecycleStage === 'captain_review') &&
            planWorkflow?.enabled &&
            linkedIssueId && (
              <div className="max-h-[40vh] overflow-y-auto border-t border-border/70 bg-background/50 px-3 py-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-amber-200">
                    {isVi
                      ? 'Gửi yêu cầu lập lại Plan'
                      : 'Send revision feedback to re-plan'}
                  </span>
                  <button
                    type="button"
                    disabled={isSubmittingReplan}
                    onClick={() => setShowInlineReplanBar(false)}
                    className="text-xs text-low hover:text-high"
                  >
                    {isVi ? 'Đóng' : 'Close'}
                  </button>
                </div>
                <PlanChoices
                  decision={decision}
                  vi={isVi}
                  disabled={isSubmittingReplan}
                  revisionOnly
                />
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <textarea
                    rows={2}
                    maxLength={4000}
                    disabled={isSubmittingReplan || !planReviewPreflight}
                    value={decision.note}
                    onChange={(e) => decision.setNote(e.target.value)}
                    placeholder={
                      isVi
                        ? 'Nhập điểm cần Crew chỉnh sửa lại trong Plan...'
                        : 'Describe what Crew should adjust in the plan...'
                    }
                    className="flex-1 rounded border border-border bg-primary px-2.5 py-1.5 text-xs text-high placeholder:text-low focus:border-brand focus:outline-none resize-y"
                  />
                  <button
                    type="button"
                    disabled={isSubmittingReplan || !planReviewPreflight}
                    onClick={() => void handleSubmitInlineReplan()}
                    className="inline-flex items-center justify-center rounded bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand hover:bg-brand-hover transition-colors disabled:opacity-50 shrink-0"
                  >
                    {isSubmittingReplan
                      ? isVi
                        ? 'Đang gửi…'
                        : 'Sending…'
                      : isVi
                        ? 'Gửi & Lập lại Plan'
                        : 'Submit & Re-plan'}
                  </button>
                </div>
                {replanError && (
                  <p role="alert" className="text-xs text-error">
                    {replanError}
                  </p>
                )}
              </div>
            )}
        </div>
      )}
      {showPlanApproveModal && linkedIssueId && (
        <PlanReview
          issue={linkedIssueId}
          label={linkedIssue?.simple_id ?? 'Plan'}
          title={linkedIssue?.title}
          workspaceId={planWorkflow?.workspace ?? workspaceId}
          vi={isVi}
          variant="modal_only"
          openInitially
          initialFocus="approve"
          onClose={() => {
            setShowPlanApproveModal(false);
            setIsStartingExecution(false);
          }}
        />
      )}

      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="truncate font-ibm-plex-mono text-normal"
            title={
              isViewingHistoricalMilestone && activeMilestone
                ? activeMilestone.toolName
                : effectiveArtifactPath
            }
          >
            {isViewingHistoricalMilestone && activeMilestone
              ? `${activeMilestone.chipLabel} · ${activeMilestone.toolName}`
              : displayArtifactPath}
          </span>
          {linkedIssue?.simple_id && !isViewingHistoricalMilestone && (
            <span className="shrink-0 rounded border border-border bg-primary px-1.5 py-0.5 font-ibm-plex-mono text-[10px] text-low">
              {linkedIssue.simple_id}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {(isMarkdown || isJsonLike) && (
            <div className="inline-flex rounded-sm border border-border bg-primary p-0.5">
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, { docSubMode: 'rendered' })
                }
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  docSubMode === 'rendered'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                {isJsonLike ? 'Format JSON' : 'Xem đẹp'}
              </button>
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, { docSubMode: 'raw' })
                }
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  docSubMode === 'raw'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                Raw
              </button>
            </div>
          )}

          {content != null && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-primary px-2 text-xs text-low hover:text-normal transition-colors"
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

          <a
            href={fileUrl(issueId, tab.path)}
            download={tab.title}
            aria-label="Tải xuống"
            title="Tải xuống"
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
          >
            <DownloadSimpleIcon className="size-3.5" />
          </a>

          <button
            type="button"
            onClick={() =>
              void ArtifactPreviewDialog.show({
                issueId,
                path: tab.path,
              })
            }
            aria-label="Phóng toàn màn hình"
            title="Phóng toàn màn hình"
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
          >
            <ArrowsOutSimpleIcon className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-4">
        {isLoading && content == null ? (
          <div className="flex items-center gap-2 text-xs text-low">
            <SpinnerIcon className="size-4 animate-spin" />
            <span>Đang tải tài liệu…</span>
          </div>
        ) : error && content == null ? (
          <div className="text-xs text-error">
            Không thể đọc nội dung artifact này.
          </div>
        ) : isMarkdown && docSubMode === 'rendered' ? (
          <div className="mx-auto max-w-3xl select-text">
            <MarkdownPreview
              content={displayedText}
              theme={actualTheme}
              onCommentSection={isPlanTab ? handleCommentSection : undefined}
              resolveCodeFile={isPlanTab ? resolveCodeFile : undefined}
              onOpenCodeFile={isPlanTab ? handleOpenCodeFile : undefined}
            />
          </div>
        ) : (
          <CodeViewBody
            filePath={tab.path}
            contents={displayedText}
            theme={actualTheme}
            wrapText
            lineStart={tab.lineStart}
            lineEnd={tab.lineEnd}
            scrollKey={`${tab.id}:${docSubMode}`}
          />
        )}
      </div>
    </div>
  );
}

function InlineWorkspaceFileViewer({
  workspaceId,
  tab,
}: {
  workspaceId: string;
  tab: WorkbenchInspectorTab;
}) {
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const diffMode = useDiffViewMode();
  const diffs = useDiffs();
  const updateTab = useWorkbenchInspectorStore((s) => s.updateInspectorTab);
  const { openAuxiliaryTab } = useWorkspacePanelState(workspaceId);
  const fileIndexLookup = useWorkspaceFileIndex(workspaceId);
  const { repos } = useWorkspaceRepo(workspaceId);
  const queryClient = useQueryClient();
  const { activeWorkspaces } = useWorkspaceContext();
  const openInEditor = useOpenInEditor(workspaceId);
  const [copied, setCopied] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [insertedToChat, setInsertedToChat] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [selectedCodeLines, setSelectedCodeLines] = useState<{
    start: number;
    end: number;
  } | null>(null);

  const isWorkspaceRunning = useMemo(
    () => activeWorkspaces.some((w) => w.id === workspaceId && w.isRunning),
    [activeWorkspaces, workspaceId]
  );
  const wasRunningRef = useRef(isWorkspaceRunning);

  const matchedDiff = useMemo(
    () => findMatchingDiffForPath(diffs, tab.path),
    [diffs, tab.path]
  );

  // Default to Diff first whenever file has Git changes (User Decision #1)
  const effectiveSubMode: 'diff' | 'code' =
    matchedDiff && (tab.codeSubMode ?? 'diff') === 'diff' ? 'diff' : 'code';
  const isMarkdownFile = /\.(?:md|mdx|markdown)$/i.test(tab.path);
  const isSvgFile = /\.svg$/i.test(tab.path);
  const effectiveMdMode: 'rendered' | 'raw' =
    tab.docSubMode ?? (tab.lineStart ? 'raw' : 'rendered');

  const diffData = useDiffData(
    matchedDiff && !matchedDiff.contentOmitted
      ? {
          type: 'content',
          oldContent: matchedDiff.oldContent ?? '',
          newContent: matchedDiff.newContent ?? '',
          oldPath: matchedDiff.oldPath ?? undefined,
          newPath: matchedDiff.newPath ?? tab.path,
        }
      : { type: 'unified', path: tab.path, unifiedDiff: '' }
  );

  const {
    data: fileResponse,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery<WorkspaceFileContentResponse>({
    queryKey: ['workbench-file-content', workspaceId, tab.path, tab.sessionId],
    queryFn: async () => {
      const params = new URLSearchParams({ path: tab.path });
      if (tab.sessionId) params.set('session_id', tab.sessionId);
      const res = await makeLocalApiRequest(
        `/api/workspaces/${workspaceId}/files/content?${params.toString()}`
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const body = await res.json();
      if (!body?.success || !body.data) {
        throw new Error(body?.message || 'Không thể đọc tệp');
      }
      return body.data as WorkspaceFileContentResponse;
    },
    enabled: Boolean(workspaceId && tab.path) && effectiveSubMode === 'code',
    refetchInterval: isWorkspaceRunning ? 2500 : false,
  });

  useEffect(() => {
    if (wasRunningRef.current && !isWorkspaceRunning) {
      if (effectiveSubMode === 'code') {
        void refetch();
      }
      void queryClient.invalidateQueries({
        queryKey: ['workbench-folder-files', workspaceId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['workspace-file-index', workspaceId],
      });
    }
    wasRunningRef.current = isWorkspaceRunning;
  }, [effectiveSubMode, isWorkspaceRunning, queryClient, refetch, workspaceId]);

  const resolveCodeFile = useMemo(
    () =>
      (rawCode: string): MarkdownResolvedCodeFile | null => {
        const target = resolveInlineCodeFileTarget(rawCode, {
          findMatchingDiffPath: (candidatePath) => {
            const match = findMatchingDiffForPath(diffs, candidatePath);
            return match?.newPath ?? match?.oldPath ?? null;
          },
          lookup: fileIndexLookup,
        });
        if (!target) return null;
        const hashMatch = /#L(\d+)/i.exec(target);
        const path = hashMatch ? target.slice(0, hashMatch.index) : target;
        const lineStart = hashMatch
          ? Number.parseInt(hashMatch[1], 10)
          : undefined;
        return {
          path,
          ...(lineStart && Number.isFinite(lineStart) ? { lineStart } : {}),
        };
      },
    [diffs, fileIndexLookup]
  );

  const handleOpenCodeFile = useCallback(
    (resolved: MarkdownResolvedCodeFile) => {
      openInWorkbench(workspaceId, {
        type: 'file',
        path: resolved.path,
        sessionId: tab.sessionId,
        lineStart: resolved.lineStart,
        hasDiff: Boolean(findMatchingDiffForPath(diffs, resolved.path)),
      });
    },
    [diffs, tab.sessionId, workspaceId]
  );

  const isShowingRenderedPreview =
    effectiveSubMode === 'code' &&
    (isMarkdownFile || isSvgFile) &&
    effectiveMdMode === 'rendered';

  const FileIcon = useMemo(
    () => getFileIcon(tab.path, actualTheme),
    [actualTheme, tab.path]
  );

  const displayPath =
    fileResponse?.display_path || matchedDiff?.newPath || tab.path;
  const copySource =
    effectiveSubMode === 'diff'
      ? (matchedDiff?.newContent ?? '')
      : (fileResponse?.content ?? '');

  const handleCopy = async () => {
    if (!copySource) return;
    await writeClipboardViaBridge(copySource);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const handleInsertToChat = () => {
    const startLine = selectedCodeLines?.start ?? tab.lineStart;
    const endLine = selectedCodeLines?.end ?? tab.lineEnd;
    const refText = formatWorkspaceChatFileMention(displayPath, {
      singleRepoName: repos.length === 1 ? repos[0].name : null,
      defaultWorkingDir:
        repos.length === 1 ? repos[0].default_working_dir : null,
      lineStart: startLine,
      lineEnd: endLine,
    });
    if (!refText) return;
    window.dispatchEvent(
      new CustomEvent('hivekanban:insert-chat-markdown', {
        detail: { workspaceId, markdown: refText },
      })
    );
    setInsertedToChat(true);
    window.setTimeout(() => setInsertedToChat(false), 1500);
  };

  const handleCopyPath = async () => {
    await writeClipboardViaBridge(displayPath);
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1200);
  };

  const additions = matchedDiff?.additions ?? diffData.additions;
  const deletions = matchedDiff?.deletions ?? diffData.deletions;

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-primary">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileIcon className="size-4 shrink-0" />
          <span
            className="truncate font-ibm-plex-mono text-high"
            title={displayPath}
          >
            {displayPath}
          </span>
          {tab.lineStart && (
            <span className="shrink-0 rounded border border-border bg-primary/70 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] text-brand">
              L{tab.lineStart}
              {tab.lineEnd && tab.lineEnd > tab.lineStart
                ? `–${tab.lineEnd}`
                : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {(isMarkdownFile || isSvgFile) && (
            <div className="inline-flex rounded-sm border border-border bg-primary p-0.5">
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, {
                    codeSubMode: 'code',
                    docSubMode: 'rendered',
                  })
                }
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  effectiveSubMode === 'code' && effectiveMdMode === 'rendered'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                Preview
              </button>
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, {
                    codeSubMode: 'code',
                    docSubMode: 'raw',
                  })
                }
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  effectiveSubMode === 'code' && effectiveMdMode === 'raw'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                Code
              </button>
            </div>
          )}

          {matchedDiff ? (
            <div className="inline-flex rounded-sm border border-border bg-primary p-0.5">
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, { codeSubMode: 'diff' })
                }
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  effectiveSubMode === 'diff'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                <span>Diff</span>
                {(additions > 0 || deletions > 0) && (
                  <span className="font-ibm-plex-mono text-[11px] opacity-90">
                    {additions > 0 ? `+${additions}` : ''}
                    {additions > 0 && deletions > 0 ? ' ' : ''}
                    {deletions > 0 ? `-${deletions}` : ''}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, { codeSubMode: 'code' })
                }
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium transition-colors',
                  effectiveSubMode === 'code'
                    ? 'bg-brand text-white'
                    : 'text-low hover:text-normal'
                )}
              >
                Code
              </button>
            </div>
          ) : (
            !(isMarkdownFile || isSvgFile) && (
              <span className="hidden sm:inline-flex rounded-sm border border-border bg-primary/60 px-2 py-0.5 font-ibm-plex-mono text-[11px] text-low">
                Read-only
              </span>
            )
          )}

          {effectiveSubMode === 'code' &&
            !isShowingRenderedPreview &&
            !fileResponse?.is_binary &&
            !isLoading &&
            !error && (
              <button
                type="button"
                onClick={() => setWrapLines((v) => !v)}
                title={
                  wrapLines
                    ? 'Tắt tự xuống dòng (Word Wrap)'
                    : 'Bật tự xuống dòng (Word Wrap)'
                }
                className={cn(
                  'inline-flex h-7 items-center rounded-sm border px-2 text-xs transition-colors',
                  wrapLines
                    ? 'border-brand/50 bg-brand/15 text-brand font-medium'
                    : 'border-border bg-primary text-low hover:text-normal'
                )}
              >
                Wrap
              </button>
            )}

          <button
            type="button"
            onClick={handleInsertToChat}
            title="Chèn @đường_dẫn (kèm dòng đang chọn) vào ô nhập Chat"
            className="inline-flex h-7 items-center gap-1 rounded-sm border border-sky-500/35 bg-sky-500/10 px-2 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/20"
          >
            {insertedToChat ? (
              <CheckIcon className="size-3.5 text-emerald-400" weight="bold" />
            ) : (
              <AtIcon className="size-3.5" weight="bold" />
            )}
            <span className="hidden md:inline">
              {insertedToChat ? 'Đã chèn' : 'Chat'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyPath()}
            title="Copy đường dẫn tệp"
            aria-label="Copy đường dẫn tệp"
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
          >
            {copiedPath ? (
              <CheckIcon className="size-3.5 text-emerald-400" weight="bold" />
            ) : (
              <ClipboardTextIcon className="size-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void openInEditor({ filePath: displayPath })}
            title="Mở trong Editor / IDE"
            aria-label="Mở trong Editor / IDE"
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
          >
            <ArrowSquareOutIcon className="size-3.5" />
          </button>

          {effectiveSubMode === 'code' && (
            <button
              type="button"
              onClick={() => void refetch()}
              title="Làm mới nội dung tệp"
              aria-label="Làm mới nội dung tệp"
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-primary text-low hover:text-normal transition-colors"
            >
              <ArrowsClockwiseIcon
                className={cn(
                  'size-3.5',
                  isFetching && !isLoading && 'animate-spin text-sky-400'
                )}
              />
            </button>
          )}

          {copySource && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-primary px-2 text-xs text-low hover:text-normal transition-colors"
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
        </div>
      </div>

      {effectiveSubMode === 'diff' && matchedDiff ? (
        matchedDiff.contentOmitted ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-low">
            <p>Diff của tệp này quá lớn nên được thu gọn.</p>
            <button
              type="button"
              onClick={() => openAuxiliaryTab(RIGHT_MAIN_PANEL_MODES.CHANGES)}
              className="rounded-sm border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-high hover:border-brand/60 transition-colors"
            >
              Mở trong tab Changes
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto p-2">
            <DiffViewBody
              fileDiffMetadata={diffData.fileDiffMetadata}
              unifiedDiff={diffData.unifiedDiff}
              isValid={diffData.isValid}
              hideLineNumbers={diffData.hideLineNumbers}
              theme={actualTheme}
              diffMode={diffMode}
            />
          </div>
        )
      ) : (
        <div className="flex-1 min-h-0 overflow-auto py-2">
          {isLoading ? (
            <div className="flex items-center gap-2 px-4 py-3 text-xs text-low">
              <SpinnerIcon className="size-4 animate-spin" />
              <span>Đang tải mã nguồn…</span>
            </div>
          ) : error ? (
            <div className="px-4 py-3 text-xs text-error">
              Không tìm thấy hoặc không có quyền đọc tệp: {tab.path}
            </div>
          ) : fileResponse?.is_binary ? (
            <div className="px-4 py-3 text-xs text-low">
              Đây là tệp nhị phân ({formatBytes(fileResponse.size_bytes)}),
              không hiển thị dạng văn bản.
            </div>
          ) : isSvgFile &&
            effectiveMdMode === 'rendered' &&
            fileResponse?.content ? (
            <div className="flex h-full min-h-[240px] items-center justify-center p-6">
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(fileResponse.content)}`}
                alt={displayPath}
                className="max-h-[70vh] max-w-full rounded-md border border-border bg-secondary/20 p-4 object-contain"
              />
            </div>
          ) : isMarkdownFile && effectiveMdMode === 'rendered' ? (
            <div className="mx-auto max-w-[820px] px-6 py-4">
              {fileResponse?.truncated && (
                <div className="mb-3 rounded-sm border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
                  Tệp lớn hơn 1 MiB — đang hiển thị phần đầu tệp.
                </div>
              )}
              <MarkdownPreview
                content={fileResponse?.content ?? ''}
                theme={actualTheme}
                resolveCodeFile={resolveCodeFile}
                onOpenCodeFile={handleOpenCodeFile}
              />
            </div>
          ) : (
            <div className="px-1">
              {fileResponse?.truncated && (
                <div className="mx-2 mb-2 rounded-sm border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
                  Tệp lớn hơn 1 MiB — đang hiển thị phần đầu tệp.
                </div>
              )}
              <CodeViewBody
                filePath={displayPath}
                contents={fileResponse?.content ?? ''}
                theme={actualTheme}
                wrapText={wrapLines}
                lineStart={tab.lineStart}
                lineEnd={tab.lineEnd}
                scrollKey={`${tab.id}:${tab.lineStart ?? 0}:${tab.lineEnd ?? 0}`}
                onSelectedLinesChange={setSelectedCodeLines}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function InlineSubagentInspector({ tab }: { tab: WorkbenchInspectorTab }) {
  const { theme } = useTheme();
  const actualTheme = getActualTheme(theme);
  const subagent = tab.subagent;
  const steps = subagent?.steps ?? [];
  const hasSteps = steps.length > 0;
  const isRunning = subagent?.status === 'running';
  const hasResult = Boolean(subagent?.resultContent);

  const [activeSubTab, setActiveSubTab] = useState<
    'steps' | 'prompt' | 'output'
  >(hasSteps ? 'steps' : hasResult ? 'output' : 'prompt');

  useEffect(() => {
    if (!hasSteps && activeSubTab === 'steps') {
      setActiveSubTab(hasResult ? 'output' : 'prompt');
    }
  }, [activeSubTab, hasResult, hasSteps]);

  if (!subagent) {
    return (
      <div className="p-double text-xs text-low">
        Không có dữ liệu subagent.
      </div>
    );
  }

  const renderStepIcon = (kind: string) => {
    switch (kind) {
      case 'read':
        return <FileTextIcon className="size-3.5 text-sky-400 shrink-0" />;
      case 'edit':
        return (
          <PencilSimpleIcon className="size-3.5 text-amber-400 shrink-0" />
        );
      case 'command':
        return (
          <TerminalWindowIcon className="size-3.5 text-emerald-400 shrink-0" />
        );
      case 'search':
        return (
          <MagnifyingGlassIcon className="size-3.5 text-violet-400 shrink-0" />
        );
      case 'web':
        return <GlobeIcon className="size-3.5 text-cyan-400 shrink-0" />;
      default:
        return <WrenchIcon className="size-3.5 text-low shrink-0" />;
    }
  };

  return (
    <div className="h-full min-h-0 flex flex-col bg-primary">
      <div className="px-base py-base border-b border-border flex flex-col gap-1.5 bg-secondary/20">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <CpuIcon className="size-4 text-brand shrink-0" />
            <span className="text-xs font-semibold uppercase tracking-wide text-low">
              {subagent.subagentType || 'Subagent'}
            </span>
          </div>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium shrink-0',
              subagent.status === 'running' &&
                'bg-amber-500/15 text-amber-300 border border-amber-500/30',
              subagent.status === 'success' &&
                'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30',
              (subagent.status === 'failed' ||
                subagent.status === 'timed_out') &&
                'bg-error/15 text-error border border-error/30'
            )}
          >
            {subagent.status === 'running' && (
              <SpinnerIcon className="size-3 animate-spin" />
            )}
            {subagent.status === 'success' && (
              <CheckCircleIcon className="size-3" weight="fill" />
            )}
            {(subagent.status === 'failed' ||
              subagent.status === 'timed_out') && (
              <XCircleIcon className="size-3" weight="fill" />
            )}
            {subagent.status === 'running'
              ? 'Đang chạy'
              : subagent.status === 'success'
                ? 'Hoàn thành'
                : subagent.status === 'timed_out'
                  ? 'Quá thời gian'
                  : 'Thất bại'}
          </span>
        </div>
        <div className="text-sm font-medium text-high break-words">
          {subagent.description}
        </div>
      </div>

      <div className="px-base py-1.5 border-b border-border flex items-center gap-1 bg-secondary/10">
        {hasSteps && (
          <button
            type="button"
            onClick={() => setActiveSubTab('steps')}
            className={cn(
              'px-2 py-1 rounded text-xs font-medium transition-colors',
              activeSubTab === 'steps'
                ? 'bg-brand text-white'
                : 'text-low hover:text-high hover:bg-secondary/40'
            )}
          >
            Hoạt động ({steps.length})
          </button>
        )}
        <button
          type="button"
          onClick={() => setActiveSubTab('prompt')}
          className={cn(
            'px-2 py-1 rounded text-xs font-medium transition-colors',
            activeSubTab === 'prompt'
              ? 'bg-brand text-white'
              : 'text-low hover:text-high hover:bg-secondary/40'
          )}
        >
          Prompt giao việc
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('output')}
          className={cn(
            'px-2 py-1 rounded text-xs font-medium transition-colors',
            activeSubTab === 'output'
              ? 'bg-brand text-white'
              : 'text-low hover:text-high hover:bg-secondary/40'
          )}
        >
          Kết quả
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-base">
        {activeSubTab === 'steps' && hasSteps ? (
          <div className="flex flex-col gap-1.5">
            {steps.map((step) => (
              <div
                key={step.id}
                className="flex items-start justify-between gap-2 rounded-sm border border-border bg-secondary/20 px-2.5 py-2"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <div className="mt-0.5">{renderStepIcon(step.kind)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-high">
                      {step.label}
                    </div>
                    {step.target && (
                      <div className="text-[11px] text-low font-ibm-plex-mono break-all mt-0.5">
                        {step.target}
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className={cn(
                    'text-[11px] shrink-0 font-medium',
                    step.status === 'done' && 'text-emerald-400',
                    step.status === 'failed' && 'text-error',
                    (!step.status || step.status === 'running') &&
                      'text-amber-300'
                  )}
                >
                  {step.status === 'done'
                    ? '✓ Xong'
                    : step.status === 'failed'
                      ? '✕ Lỗi'
                      : 'Đang chạy...'}
                </span>
              </div>
            ))}
          </div>
        ) : activeSubTab === 'prompt' ? (
          <div className="rounded-sm border border-border bg-secondary/20 p-3 text-xs text-normal whitespace-pre-wrap break-words leading-relaxed">
            {subagent.description}
          </div>
        ) : subagent.resultContent ? (
          <div className="prose prose-sm dark:prose-invert max-w-none">
            <MarkdownPreview
              content={subagent.resultContent}
              theme={actualTheme}
            />
          </div>
        ) : (
          <div className="text-xs text-low py-4 text-center">
            {isRunning
              ? 'Subagent đang chạy, chưa có kết quả cuối cùng...'
              : 'Subagent không trả về nội dung kết quả.'}
          </div>
        )}
      </div>
    </div>
  );
}

function normalizeInspectorTodoStatus(status?: string | null) {
  const s = (status || '').toLowerCase();
  if (s === 'completed' || s === 'done') return 'completed';
  if (
    s === 'in_progress' ||
    s === 'in-progress' ||
    s === 'active' ||
    s === 'running'
  )
    return 'in_progress';
  if (s === 'cancelled' || s === 'canceled' || s === 'skipped')
    return 'cancelled';
  if (s === 'failed' || s === 'error') return 'failed';
  return 'pending';
}

function InlineTodoChecklistInspector({ tab }: { tab: WorkbenchInspectorTab }) {
  const todos = tab.todos?.todos ?? [];
  const snapshots = tab.todos?.snapshots ?? [];
  const total = todos.length;
  const completed = todos.filter(
    (t) => normalizeInspectorTodoStatus(t.status) === 'completed'
  ).length;
  const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;

  return (
    <div className="h-full min-h-0 flex flex-col bg-primary">
      <div className="px-base py-base border-b border-border flex flex-col gap-2 bg-secondary/20">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ListChecksIcon className="size-4 text-sky-400 shrink-0" />
            <span className="text-xs font-semibold text-high">
              Tiến độ các bước
            </span>
          </div>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-ibm-plex-mono text-[11px] font-medium shrink-0',
              percentage === 100
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                : 'border-sky-500/35 bg-sky-500/15 text-sky-300'
            )}
          >
            {completed}/{total} ({percentage}%)
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-border overflow-hidden">
          <div
            className={cn(
              'h-full transition-all duration-300 rounded-full',
              percentage === 100 ? 'bg-emerald-500' : 'bg-sky-500'
            )}
            style={{ width: `${percentage}%` }}
          />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-base space-y-4">
        {todos.length === 0 ? (
          <div className="text-xs text-low py-4 text-center">
            Chưa có danh sách bước thực hiện.
          </div>
        ) : (
          <div className="space-y-1.5">
            {todos.map((item, idx) => {
              const norm = normalizeInspectorTodoStatus(item.status);
              return (
                <div
                  key={`${item.content}-${idx}`}
                  className="flex items-start gap-2.5 rounded-sm border border-border bg-secondary/20 px-2.5 py-2 text-xs"
                >
                  <span className="font-ibm-plex-mono text-[11px] text-low pt-0.5 shrink-0">
                    #{idx + 1}
                  </span>
                  <span className="pt-0.5 shrink-0">
                    {norm === 'completed' ? (
                      <CheckCircleIcon
                        className="size-3.5 text-emerald-400"
                        weight="fill"
                      />
                    ) : norm === 'in_progress' ? (
                      <SpinnerIcon className="size-3.5 animate-spin text-sky-400" />
                    ) : norm === 'failed' ? (
                      <XCircleIcon
                        className="size-3.5 text-error"
                        weight="fill"
                      />
                    ) : (
                      <span className="inline-block size-3.5 rounded-full border border-low/60" />
                    )}
                  </span>
                  <span
                    className={cn(
                      'flex-1 leading-5 break-words',
                      norm === 'completed' && 'text-low line-through',
                      norm === 'cancelled' && 'text-gray-400 line-through',
                      norm === 'in_progress' && 'text-high font-medium',
                      norm === 'failed' && 'text-error',
                      norm === 'pending' && 'text-normal'
                    )}
                  >
                    {item.content}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 rounded border px-1.5 py-0.5 font-ibm-plex-mono text-[10px]',
                      norm === 'completed' &&
                        'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                      norm === 'in_progress' &&
                        'border-sky-500/30 bg-sky-500/10 text-sky-300',
                      norm === 'failed' &&
                        'border-error/30 bg-error/10 text-error',
                      (norm === 'pending' || norm === 'cancelled') &&
                        'border-border bg-primary text-low'
                    )}
                  >
                    {norm}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {snapshots.length > 0 && (
          <div className="border-t border-border pt-3 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-low">
              Lịch sử cập nhật ({snapshots.length} sự kiện)
            </div>
            <div className="space-y-1.5">
              {snapshots.map((snap, idx) => {
                const snapTotal = snap.todos.length;
                const snapDone = snap.todos.filter(
                  (t) => normalizeInspectorTodoStatus(t.status) === 'completed'
                ).length;
                const snapActive = snap.todos.find(
                  (t) =>
                    normalizeInspectorTodoStatus(t.status) === 'in_progress'
                );
                return (
                  <div
                    key={snap.key || idx}
                    className="rounded-sm border border-border/70 bg-secondary/10 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2 font-ibm-plex-mono">
                      <span className="text-sky-400 truncate">
                        #{idx + 1} · {snap.toolName}
                      </span>
                      <span className="text-low shrink-0">
                        {snapDone}/{snapTotal} xong
                      </span>
                    </div>
                    {snapActive && (
                      <div className="mt-0.5 truncate text-normal">
                        → {snapActive.content}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function InlineBackgroundTaskInspector({
  workspaceId,
  tab,
}: {
  workspaceId: string;
  tab: WorkbenchInspectorTab;
}) {
  const updateTab = useWorkbenchInspectorStore((s) => s.updateInspectorTab);
  const [errorOnly, setErrorOnly] = useState(false);
  const [copied, setCopied] = useState(false);

  const group = tab.bgTask;
  const events = group?.events ?? [];
  const activeEvent =
    events.find((e) => e.key === tab.activeBgEventKey) ??
    events[events.length - 1] ??
    null;

  if (!group) {
    return (
      <div className="p-double text-xs text-low">
        Không có dữ liệu tiến trình nền.
      </div>
    );
  }

  const rawText = activeEvent?.cleanOutput || activeEvent?.summaryLine || '';
  const displayedText = errorOnly
    ? rawText
        .split('\n')
        .filter((l) =>
          /(?:error|fail|panic|passed|test result:|success|terminated|killed)/i.test(
            l
          )
        )
        .join('\n') || '(Không có dòng kết quả / lỗi trong mốc này)'
    : rawText || '(Chưa có log output)';

  const handleCopy = async () => {
    if (!displayedText) return;
    await writeClipboardViaBridge(displayedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const stateBadge =
    group.latestState === 'done'
      ? {
          cls: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
          label: 'Hoàn tất',
        }
      : group.latestState === 'killed'
        ? {
            cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
            label: 'Đã dừng',
          }
        : group.latestState === 'failed'
          ? {
              cls: 'border-error/40 bg-error/15 text-error',
              label: 'Thất bại',
            }
          : {
              cls: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
              label: 'Đang chạy',
            };

  return (
    <div className="h-full min-h-0 flex flex-col bg-primary">
      <div className="px-3 py-2.5 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-secondary/25">
        <div className="flex items-center gap-2 min-w-0">
          <TerminalWindowIcon className="size-4 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold text-high truncate">
            {group.shortId
              ? `${group.targetKind === 'subagent' ? 'Subagent nền' : 'Tiến trình'} #${group.shortId}`
              : 'Tiến trình chạy nền'}
          </span>
          <span className="rounded border border-border bg-primary px-1.5 py-0.5 font-ibm-plex-mono text-[10px] text-low shrink-0">
            {group.sourceTool}
          </span>
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 font-ibm-plex-mono text-[10px] font-medium shrink-0',
              stateBadge.cls
            )}
          >
            {stateBadge.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setErrorOnly((v) => !v)}
            className={cn(
              'rounded-sm border px-2 py-1 text-[11px] transition-colors',
              errorOnly
                ? 'border-brand/50 bg-brand/15 text-high'
                : 'border-border bg-primary text-low hover:text-normal'
            )}
          >
            Chỉ xem Kết quả / Lỗi
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-primary px-2 text-xs text-low hover:text-normal transition-colors"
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
                <span>Copy Log</span>
              </>
            )}
          </button>
        </div>
      </div>

      {events.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-background/40 px-3 py-2">
          {events.map((ev) => {
            const selected = activeEvent?.key === ev.key;
            return (
              <button
                key={ev.key}
                type="button"
                onClick={() =>
                  updateTab(workspaceId, tab.id, { activeBgEventKey: ev.key })
                }
                className={cn(
                  'rounded border px-2 py-1 text-[11px] transition-colors',
                  selected
                    ? 'border-brand/60 bg-brand/15 text-high font-medium'
                    : 'border-border bg-primary/70 text-low hover:text-high'
                )}
              >
                {ev.chipLabel}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {(activeEvent?.logPath || activeEvent?.input != null) && (
          <div className="flex flex-wrap items-center justify-between gap-2 font-ibm-plex-mono text-[11px] text-low">
            {activeEvent.logPath && (
              <span className="truncate">Log: {activeEvent.logPath}</span>
            )}
            {activeEvent.input != null && (
              <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
                stdin: {JSON.stringify(activeEvent.input)}
              </span>
            )}
          </div>
        )}
        <pre className="rounded-md border border-border bg-secondary/20 p-3 font-ibm-plex-mono text-[11.5px] leading-relaxed text-normal whitespace-pre-wrap break-words">
          {displayedText}
        </pre>
      </div>
    </div>
  );
}

export function WorkbenchInspectorContainer({
  workspaceId,
  className,
}: WorkbenchInspectorContainerProps) {
  const tabs = useWorkbenchInspectorStore(
    (s) => s.tabsByWorkspace[workspaceId]
  );
  const { isLeftMainPanelVisible, setLeftMainPanelVisible } =
    useWorkspacePanelState(workspaceId);
  const rawActiveTabId = useWorkbenchInspectorStore(
    (s) => s.activeTabIdByWorkspace[workspaceId]
  );

  const activeTab = useMemo(() => {
    const list = tabs ?? [];
    if (rawActiveTabId === '') return undefined;
    if (rawActiveTabId) {
      return list.find((t) => t.id === rawActiveTabId) ?? list[0];
    }
    return list[0];
  }, [rawActiveTabId, tabs]);

  if (!activeTab) {
    return (
      <WorkspaceFolderExplorer
        workspaceId={workspaceId}
        className={className}
      />
    );
  }

  const media = inspectorMediaKind(activeTab);
  const showAsImage =
    activeTab.kind === 'image' ||
    ((activeTab.kind === 'artifact' || activeTab.kind === 'file') &&
      isImageFileOrMime(activeTab.path, activeTab.mime));

  return (
    <div className={cn('h-full min-h-0 min-w-0 flex flex-col', className)}>
      {/* Keep the Plan mounted while inspecting its mockup so switching tabs
          preserves the pinned snapshot, reading position and decision settings. */}
      {tabs?.map((tab) => {
        const active = tab.id === activeTab.id;
        if (tab.kind === 'plan_mockup' && tab.mockup)
          return (
            <div key={tab.id} hidden={!active} className="h-full min-h-0">
              <PlanMockup
                snapshot={tab.mockup}
                expanded={!isLeftMainPanelVisible}
                onToggleExpand={() =>
                  setLeftMainPanelVisible(!isLeftMainPanelVisible)
                }
                onClose={() =>
                  useWorkbenchInspectorStore
                    .getState()
                    .closeInspectorTab(workspaceId, tab.id)
                }
              />
            </div>
          );
        if (
          tab.isPlanDoc &&
          tab.kind === 'artifact' &&
          (active || activeTab.kind === 'plan_mockup')
        )
          return (
            <div key={tab.id} hidden={!active} className="h-full min-h-0">
              <InlineArtifactDocViewer workspaceId={workspaceId} tab={tab} />
            </div>
          );
        return null;
      })}
      {activeTab.kind === 'plan_mockup' ||
      (activeTab.kind === 'artifact' &&
        activeTab.isPlanDoc) ? null : activeTab.kind === 'subagent' ? (
        <InlineSubagentInspector key={activeTab.id} tab={activeTab} />
      ) : activeTab.kind === 'todos' ? (
        <InlineTodoChecklistInspector key={activeTab.id} tab={activeTab} />
      ) : activeTab.kind === 'bg_task' ? (
        <InlineBackgroundTaskInspector
          key={activeTab.id}
          workspaceId={workspaceId}
          tab={activeTab}
        />
      ) : media ? (
        <InlineMediaViewer
          key={activeTab.id}
          tab={activeTab}
          workspaceId={workspaceId}
          kind={media}
        />
      ) : showAsImage ? (
        <InlineImageViewer
          key={activeTab.id}
          workspaceId={workspaceId}
          tab={activeTab}
        />
      ) : activeTab.kind === 'artifact' ? (
        <InlineArtifactDocViewer
          key={activeTab.id}
          workspaceId={workspaceId}
          tab={activeTab}
        />
      ) : (
        <InlineWorkspaceFileViewer
          key={activeTab.id}
          workspaceId={workspaceId}
          tab={activeTab}
        />
      )}
    </div>
  );
}
