import { useOperationsNavigation } from '@/shared/hooks/useOperations';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftIcon,
  BrainIcon,
  CheckIcon,
  CodeIcon,
  CopyIcon,
  GlobeIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react';
import { ClickSpark } from '@vibe/ui/components/ClickSpark';
import {
  memoriesApi,
  type ApproveMemoryProposalRequest,
  type MemoryCategory,
  type MemoryInjectMode,
  type ProjectMemory,
  type ResolvedMemoryItem,
} from '@/shared/lib/api';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';

type MemoryScopeTab = 'project' | 'global';
type MemoryViewTab = 'proposals' | 'active' | 'preview';

const CATEGORY_OPTIONS: Array<{ value: MemoryCategory; label: string }> = [
  { value: 'constraint', label: 'Owner constraint' },
  { value: 'procedure', label: 'Procedure' },
  { value: 'fact', label: 'Fact (verify before use)' },
  { value: 'convention', label: 'Convention' },
  { value: 'pitfall', label: 'Pitfall' },
  { value: 'architecture', label: 'Architecture' },
  { value: 'command', label: 'Command' },
  { value: 'preference', label: 'Preference' },
];

const CATEGORY_BADGE_CLASSES: Record<MemoryCategory, string> = {
  constraint: 'border-brand text-brand',
  procedure: 'border-border text-normal',
  fact: 'border-sky-500/40 text-sky-300',
  convention: 'border-border bg-panel text-normal',
  pitfall: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  architecture: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  command: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  preference: 'border-purple-500/40 bg-purple-500/10 text-purple-300',
};

function sanitizeSlugInput(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

interface AddOrEditFormState {
  id: string | null;
  slug: string;
  category: MemoryCategory;
  inject_mode: MemoryInjectMode;
  content: string;
  rationale: string;
}

const EMPTY_FORM: AddOrEditFormState = {
  id: null,
  slug: '',
  category: 'convention',
  inject_mode: 'always',
  content: '',
  rationale: '',
};

export function ProjectMemoriesPage() {
  const ops = useOperationsNavigation();
  const { projectId } = useParams({ strict: false }) as { projectId?: string };
  const appNavigation = useAppNavigation();
  const queryClient = useQueryClient();

  const [scope, setScope] = useState<MemoryScopeTab>(
    projectId ? 'project' : 'global'
  );
  const [activeTab, setActiveTab] = useState<MemoryViewTab>('proposals');
  const [hasInitializedTab, setHasInitializedTab] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'all'>(
    'all'
  );
  const [showForm, setShowForm] = useState(false);
  const [formState, setFormState] = useState<AddOrEditFormState>(EMPTY_FORM);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingProposalId, setEditingProposalId] = useState<string | null>(
    null
  );
  const [proposalDraft, setProposalDraft] = useState<{
    slug: string;
    category: MemoryCategory;
    content: string;
  } | null>(null);

  useEffect(() => {
    if (!projectId && scope === 'project') {
      setScope('global');
    }
  }, [projectId, scope]);

  const projectPageQuery = useQuery({
    queryKey: ['memories', 'project-page', projectId],
    queryFn: () => memoriesApi.getProjectPage(projectId!),
    enabled: Boolean(projectId) && scope === 'project',
  });

  const globalListQuery = useQuery({
    queryKey: ['memories', 'global-list'],
    queryFn: () => memoriesApi.listGlobal({ status: 'active' }),
    enabled: scope === 'global',
  });

  const globalProposals = useQuery({
    queryKey: ['memories', 'global-proposals'],
    queryFn: () => memoriesApi.listGlobal({ status: 'proposed' }),
    enabled: scope === 'global',
  });

  const globalResolvedQuery = useQuery({
    queryKey: ['memories', 'global-resolved'],
    queryFn: () => memoriesApi.resolveGlobal(),
    enabled: scope === 'global',
  });

  const directMemories: ProjectMemory[] = useMemo(() => {
    if (scope === 'project') {
      return projectPageQuery.data?.direct ?? [];
    }
    return globalListQuery.data ?? [];
  }, [scope, projectPageQuery.data, globalListQuery.data]);

  const inheritedMemories: ResolvedMemoryItem[] = useMemo(() => {
    if (scope === 'project') {
      return projectPageQuery.data?.inherited ?? [];
    }
    return [];
  }, [scope, projectPageQuery.data]);

  const proposals: ProjectMemory[] = useMemo(() => {
    if (scope === 'project') {
      return projectPageQuery.data?.proposals ?? [];
    }
    return globalProposals.data ?? [];
  }, [scope, projectPageQuery.data, globalProposals.data]);

  const resolved =
    scope === 'project'
      ? projectPageQuery.data?.resolved
      : globalResolvedQuery.data;

  // Default to Proposals when pending proposals exist, otherwise Active Memories.
  useEffect(() => {
    if (hasInitializedTab) return;
    if (scope === 'global') {
      setActiveTab('active');
      setHasInitializedTab(true);
      return;
    }
    if (projectPageQuery.data) {
      setActiveTab(
        projectPageQuery.data.proposals.length > 0 ? 'proposals' : 'active'
      );
      setHasInitializedTab(true);
    }
  }, [scope, projectPageQuery.data, hasInitializedTab]);

  const invalidateMemories = async () => {
    await queryClient.invalidateQueries({ queryKey: ['memories'] });
  };

  const upsertMutation = useMutation({
    mutationFn: async (state: AddOrEditFormState) => {
      const slug = sanitizeSlugInput(state.slug || state.content.slice(0, 48));
      if (!slug) {
        throw new Error('Slug is required.');
      }
      if (state.id) {
        return memoriesApi.update(state.id, {
          slug,
          category: state.category,
          inject_mode: state.inject_mode,
          content: state.content.trim(),
          rationale: state.rationale.trim() || null,
        });
      }
      const payload = {
        slug,
        category: state.category,
        inject_mode: state.inject_mode,
        content: state.content.trim(),
        rationale: state.rationale.trim() || null,
      };
      if (scope === 'global' || !projectId) {
        return memoriesApi.upsertGlobal(payload);
      }
      return memoriesApi.upsertProject(projectId, payload);
    },
    onSuccess: async () => {
      setShowForm(false);
      setFormState(EMPTY_FORM);
      await invalidateMemories();
    },
  });

  const toggleInjectMutation = useMutation({
    mutationFn: (memory: ProjectMemory) =>
      memoriesApi.update(memory.id, {
        inject_mode: memory.inject_mode === 'always' ? 'on_demand' : 'always',
      }),
    onSuccess: invalidateMemories,
  });

  const approveMutation = useMutation({
    mutationFn: ({
      id,
      overrides,
    }: {
      id: string;
      overrides?: Partial<ApproveMemoryProposalRequest>;
    }) => memoriesApi.approve(id, overrides),
    onSuccess: async () => {
      setEditingProposalId(null);
      setProposalDraft(null);
      await invalidateMemories();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (memoryId: string) => memoriesApi.delete(memoryId),
    onSuccess: invalidateMemories,
  });

  const filteredDirect = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return directMemories.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.slug.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.rationale ?? '').toLowerCase().includes(q)
      );
    });
  }, [directMemories, categoryFilter, searchQuery]);

  const filteredInherited = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inheritedMemories.filter((item) => {
      if (categoryFilter !== 'all' && item.memory.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.memory.slug.toLowerCase().includes(q) ||
        item.memory.content.toLowerCase().includes(q) ||
        item.scope_name.toLowerCase().includes(q)
      );
    });
  }, [inheritedMemories, categoryFilter, searchQuery]);

  const activeBySlug = useMemo(() => {
    const map = new Map<string, ProjectMemory>();
    for (const item of inheritedMemories) {
      map.set(item.memory.slug, item.memory);
    }
    for (const item of directMemories) {
      map.set(item.slug, item);
    }
    return map;
  }, [directMemories, inheritedMemories]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1400);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  const budgetTokens = resolved?.budget_tokens ?? 1500;
  const usedTokens = resolved?.estimated_always_tokens ?? 0;
  const budgetRatio = Math.min(
    100,
    Math.round((usedTokens / Math.max(budgetTokens, 1)) * 100)
  );
  const overflowSlugs = resolved?.overflow_always_slugs ?? [];

  const isLoading =
    scope === 'project'
      ? projectPageQuery.isLoading
      : globalListQuery.isLoading || globalResolvedQuery.isLoading;

  const projectTitle =
    projectPageQuery.data?.project_name ?? (projectId ? 'Project' : 'Global');

  const mutationError =
    upsertMutation.error ||
    approveMutation.error ||
    deleteMutation.error ||
    toggleInjectMutation.error;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-primary font-ibm-plex-sans text-normal">
      {/* Header */}
      <div className="border-b border-border bg-secondary px-double py-base">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-base">
          <div className="flex items-center gap-base">
            {projectId && (
              <button
                type="button"
                onClick={() => appNavigation.goToProject(projectId)}
                className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2.5 py-1 text-xs text-normal hover:text-high cursor-pointer"
              >
                <ArrowLeftIcon className="h-3.5 w-3.5" />
                Back
              </button>
            )}
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded border border-border bg-panel text-brand">
                <BrainIcon className="h-4 w-4" weight="duotone" />
              </div>
              <div>
                <h1 className="text-base font-semibold text-high">
                  Project Memory ·{' '}
                  {scope === 'global' ? 'Global' : projectTitle}
                </h1>
                <p className="text-xs text-low">
                  Shared SQLite memory silently injected across all CLIs at
                  spawn — never touches git worktrees.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded border px-3 py-1 text-brand hover:bg-secondary"
              onClick={() =>
                ops('memory', scope === 'project' ? projectId : undefined)
              }
            >
              Memory Health
            </button>
            {/* Scope switcher */}
            {projectId && (
              <div className="inline-flex rounded border border-border bg-primary p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setScope('project');
                    setHasInitializedTab(false);
                  }}
                  className={`rounded px-2.5 py-1 cursor-pointer ${
                    scope === 'project'
                      ? 'bg-panel font-medium text-high'
                      : 'text-low hover:text-normal'
                  }`}
                >
                  This Project / Board
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScope('global');
                    setActiveTab('active');
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 cursor-pointer ${
                    scope === 'global'
                      ? 'bg-panel font-medium text-high'
                      : 'text-low hover:text-normal'
                  }`}
                >
                  <GlobeIcon className="h-3.5 w-3.5" />
                  Global
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                copyText('markdown', resolved?.rendered_block ?? '')
              }
              disabled={!resolved?.rendered_block}
              className="inline-flex items-center gap-1.5 rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-normal hover:text-high disabled:opacity-40 cursor-pointer"
            >
              {copiedKey === 'markdown' ? (
                <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <CopyIcon className="h-3.5 w-3.5" />
              )}
              Copy Markdown
            </button>

            <button
              type="button"
              onClick={() => {
                setFormState(EMPTY_FORM);
                setShowForm(true);
                setActiveTab('active');
              }}
              className="inline-flex items-center gap-1.5 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" weight="bold" />
              Add Memory
            </button>
          </div>
        </div>

        {/* Budget meter & tabs */}
        <div className="mx-auto mt-base flex max-w-5xl flex-wrap items-center justify-between gap-base">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('proposals')}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium cursor-pointer ${
                activeTab === 'proposals'
                  ? 'bg-panel text-high border border-border'
                  : 'text-low hover:text-normal'
              }`}
            >
              <SparkleIcon className="h-3.5 w-3.5 text-brand" />
              Proposals
              {proposals.length > 0 && (
                <span className="rounded bg-brand/20 px-1.5 py-0.5 font-ibm-plex-mono text-[11px] text-brand">
                  {proposals.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('active')}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium cursor-pointer ${
                activeTab === 'active'
                  ? 'bg-panel text-high border border-border'
                  : 'text-low hover:text-normal'
              }`}
            >
              Active Memories
              <span className="font-ibm-plex-mono text-[11px] text-low">
                {directMemories.length}
                {inheritedMemories.length > 0
                  ? `+${inheritedMemories.length}`
                  : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium cursor-pointer ${
                activeTab === 'preview'
                  ? 'bg-panel text-high border border-border'
                  : 'text-low hover:text-normal'
              }`}
            >
              <CodeIcon className="h-3.5 w-3.5" />
              CLI Prompt Preview
            </button>
          </div>

          <div className="flex min-w-[260px] flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] text-low">
              <span>Always-injected token budget</span>
              <span
                className={`font-ibm-plex-mono ${
                  overflowSlugs.length > 0 ? 'text-amber-300' : 'text-normal'
                }`}
              >
                ~{usedTokens} / {budgetTokens} tok
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded bg-panel">
              <div
                className={`h-full transition-all ${
                  overflowSlugs.length > 0 ? 'bg-amber-400' : 'bg-brand'
                }`}
                style={{ width: `${budgetRatio}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Main scroll area */}
      <div className="flex-1 overflow-y-auto px-double py-base">
        <div className="mx-auto flex max-w-5xl flex-col gap-base">
          {overflowSlugs.length > 0 && (
            <div className="flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-base text-xs text-amber-200">
              <WarningIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <div>
                <span className="font-medium">
                  Token budget reached ({usedTokens} / {budgetTokens} tok).
                </span>{' '}
                {overflowSlugs.length} memory rule(s) (
                <span className="font-ibm-plex-mono">
                  {overflowSlugs.join(', ')}
                </span>
                ) moved to on-demand retrieval via{' '}
                <span className="font-ibm-plex-mono">search_memories</span> or{' '}
                <span className="font-ibm-plex-mono">@memory:slug</span>.
              </div>
            </div>
          )}

          {mutationError && (
            <div className="rounded border border-red-500/40 bg-red-500/10 p-base text-xs text-red-300">
              {mutationError instanceof Error
                ? mutationError.message
                : String(mutationError)}
            </div>
          )}

          {/* Inline Add / Edit Drawer */}
          {showForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!formState.content.trim()) return;
                upsertMutation.mutate(formState);
              }}
              className="flex flex-col gap-base rounded border border-border bg-secondary p-double"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-high">
                  {formState.id
                    ? 'Edit Memory'
                    : `New ${scope === 'global' ? 'Global' : 'Project'} Memory`}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setFormState(EMPTY_FORM);
                  }}
                  className="rounded p-1 text-low hover:text-high cursor-pointer"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-base sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-low">Slug (kebab-case)</span>
                  <input
                    type="text"
                    value={formState.slug}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        slug: e.target.value,
                      }))
                    }
                    placeholder="e.g. sqlx-offline-prepare"
                    className="rounded border border-border bg-primary px-2.5 py-1.5 font-ibm-plex-mono text-xs text-high outline-none focus:border-brand"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-low">Category</span>
                  <select
                    value={formState.category}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        category: e.target.value as MemoryCategory,
                      }))
                    }
                    className="rounded border border-border bg-primary px-2.5 py-1.5 text-xs text-high outline-none focus:border-brand"
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-low">Injection Mode</span>
                  <select
                    value={formState.inject_mode}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        inject_mode: e.target.value as MemoryInjectMode,
                      }))
                    }
                    className="rounded border border-border bg-primary px-2.5 py-1.5 text-xs text-high outline-none focus:border-brand"
                  >
                    <option value="always">Always (auto-inject)</option>
                    <option value="on_demand">
                      On-demand (@memory / search)
                    </option>
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-low">Durable Rule (1-5 sentences)</span>
                <textarea
                  rows={3}
                  required
                  value={formState.content}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, content: e.target.value }))
                  }
                  placeholder="Concrete command, invariant, or pitfall all CLI agents should know…"
                  className="rounded border border-border bg-primary p-base text-xs text-high outline-none focus:border-brand"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-low">Rationale (optional)</span>
                <input
                  type="text"
                  value={formState.rationale}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, rationale: e.target.value }))
                  }
                  placeholder="Why this rule exists / root cause"
                  className="rounded border border-border bg-primary px-2.5 py-1.5 text-xs text-normal outline-none focus:border-brand"
                />
              </label>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setFormState(EMPTY_FORM);
                  }}
                  className="rounded border border-border bg-panel px-3 py-1.5 text-xs text-normal hover:text-high cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    upsertMutation.isPending || !formState.content.trim()
                  }
                  className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {upsertMutation.isPending ? 'Saving…' : 'Save Memory'}
                </button>
              </div>
            </form>
          )}

          {isLoading ? (
            <div className="rounded border border-border bg-secondary p-double text-xs text-low">
              Loading project memories…
            </div>
          ) : null}

          {/* Proposals Tab */}
          {!isLoading && activeTab === 'proposals' && (
            <div className="flex flex-col gap-base">
              {proposals.length === 0 ? (
                <div className="rounded border border-border bg-secondary p-double text-center text-xs text-low">
                  No pending Crew/Captain proposals right now. Crew cards can
                  submit new learnings via{' '}
                  <span className="font-ibm-plex-mono text-normal">
                    propose_memory
                  </span>{' '}
                  or you can capture one with{' '}
                  <span className="font-ibm-plex-mono text-normal">/learn</span>
                  .
                </div>
              ) : (
                proposals.map((proposal) => {
                  const existing = activeBySlug.get(proposal.slug);
                  const isEditing = editingProposalId === proposal.id;
                  return (
                    <div
                      key={proposal.id}
                      className="flex flex-col gap-base rounded border border-border bg-secondary p-base"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded border border-brand/40 bg-brand/10 px-2 py-0.5 font-ibm-plex-mono text-[11px] text-brand">
                            @{proposal.slug} · {proposal.source}
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 text-[11px] ${CATEGORY_BADGE_CLASSES[proposal.category]}`}
                          >
                            {proposal.category}
                          </span>
                          <span className="text-[11px] text-low">
                            Proposed by{' '}
                            <span className="text-normal">
                              {proposal.source}
                              {proposal.source_cli
                                ? ` (${proposal.source_cli})`
                                : ''}
                            </span>
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingProposalId(null);
                                setProposalDraft(null);
                              } else {
                                setEditingProposalId(proposal.id);
                                setProposalDraft({
                                  slug: proposal.slug,
                                  category: proposal.category,
                                  content: proposal.content,
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-1 text-[11px] text-normal hover:text-high cursor-pointer"
                          >
                            <PencilSimpleIcon className="h-3 w-3" />
                            {isEditing ? 'Cancel Edit' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            disabled={approveMutation.isPending}
                            onClick={() =>
                              approveMutation.mutate({
                                id: proposal.id,
                                overrides: {
                                  inject_mode: 'on_demand',
                                  ...(isEditing && proposalDraft
                                    ? proposalDraft
                                    : {}),
                                },
                              })
                            }
                            className="rounded border border-border bg-panel px-2.5 py-1 text-[11px] font-medium text-high hover:border-brand cursor-pointer"
                          >
                            Approve (On-demand)
                          </button>
                          <ClickSpark>
                            <button
                              type="button"
                              disabled={approveMutation.isPending}
                              onClick={() =>
                                approveMutation.mutate({
                                  id: proposal.id,
                                  overrides: {
                                    inject_mode: 'always',
                                    ...(isEditing && proposalDraft
                                      ? proposalDraft
                                      : {}),
                                  },
                                })
                              }
                              className="rounded bg-brand px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
                            >
                              Approve (Always)
                            </button>
                          </ClickSpark>
                          <button
                            type="button"
                            disabled={deleteMutation.isPending}
                            onClick={() => deleteMutation.mutate(proposal.id)}
                            className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-1 text-[11px] text-low hover:text-red-300 cursor-pointer"
                          >
                            <TrashIcon className="h-3 w-3" />
                            Reject
                          </button>
                        </div>
                      </div>

                      {existing && (
                        <div className="rounded border border-amber-500/30 bg-primary p-2 text-xs">
                          <div className="mb-1 text-[11px] font-medium text-amber-300">
                            Will replace existing active rule for @
                            {existing.slug}:
                          </div>
                          <div className="text-low line-through">
                            {existing.content}
                          </div>
                        </div>
                      )}

                      {isEditing && proposalDraft ? (
                        <div className="flex flex-col gap-2">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={proposalDraft.slug}
                              onChange={(e) =>
                                setProposalDraft((d) =>
                                  d ? { ...d, slug: e.target.value } : d
                                )
                              }
                              className="rounded border border-border bg-primary px-2 py-1 font-ibm-plex-mono text-xs text-high"
                            />
                            <select
                              value={proposalDraft.category}
                              onChange={(e) =>
                                setProposalDraft((d) =>
                                  d
                                    ? {
                                        ...d,
                                        category: e.target
                                          .value as MemoryCategory,
                                      }
                                    : d
                                )
                              }
                              className="rounded border border-border bg-primary px-2 py-1 text-xs text-high"
                            >
                              {CATEGORY_OPTIONS.filter(
                                (opt) => opt.value !== 'constraint'
                              ).map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <textarea
                            rows={3}
                            value={proposalDraft.content}
                            onChange={(e) =>
                              setProposalDraft((d) =>
                                d ? { ...d, content: e.target.value } : d
                              )
                            }
                            className="rounded border border-border bg-primary p-2 text-xs text-high"
                          />
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-high">
                          {proposal.content}
                        </p>
                      )}

                      {proposal.rationale && (
                        <p className="text-[11px] text-low">
                          Why: {proposal.rationale}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Active Memories Tab */}
          {!isLoading && activeTab === 'active' && (
            <div className="flex flex-col gap-base">
              {/* Filter bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-low" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter by slug, rule content, or rationale…"
                    className="w-full rounded border border-border bg-secondary py-1.5 pl-8 pr-3 text-xs text-high outline-none focus:border-brand"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('all')}
                    className={`rounded border px-2 py-1 text-[11px] cursor-pointer ${
                      categoryFilter === 'all'
                        ? 'border-brand bg-brand/15 text-high'
                        : 'border-border bg-secondary text-low hover:text-normal'
                    }`}
                  >
                    All
                  </button>
                  {CATEGORY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCategoryFilter(opt.value)}
                      className={`rounded border px-2 py-1 text-[11px] cursor-pointer ${
                        categoryFilter === opt.value
                          ? 'border-brand bg-brand/15 text-high'
                          : 'border-border bg-secondary text-low hover:text-normal'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Direct memories */}
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-low">
                  {scope === 'global'
                    ? 'Global rules (inherited by every project)'
                    : 'Direct rules at this scope'}
                </div>
                {filteredDirect.length === 0 ? (
                  <div className="rounded border border-border bg-secondary p-double text-center text-xs text-low">
                    No active memories match this filter yet. Click{' '}
                    <span className="font-medium text-normal">Add Memory</span>{' '}
                    or type{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      /learn &lt;rule&gt;
                    </span>{' '}
                    in any workspace chat.
                  </div>
                ) : (
                  filteredDirect.map((memory) => {
                    const mentionToken = `@[memory:${memory.slug}]`;
                    return (
                      <div
                        key={memory.id}
                        className="flex flex-col gap-2 rounded border border-border bg-secondary p-base"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => copyText(memory.id, mentionToken)}
                              title={`Copy ${mentionToken}`}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-ibm-plex-mono text-[11px] text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                            >
                              {copiedKey === memory.id ? (
                                <CheckIcon className="h-3 w-3" />
                              ) : (
                                <CopyIcon className="h-3 w-3" />
                              )}
                              {mentionToken}
                            </button>
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] ${CATEGORY_BADGE_CLASSES[memory.category]}`}
                            >
                              {memory.category}
                            </span>
                            <button
                              type="button"
                              disabled={toggleInjectMutation.isPending}
                              onClick={() =>
                                toggleInjectMutation.mutate(memory)
                              }
                              className={`rounded border px-2 py-0.5 text-[11px] cursor-pointer ${
                                memory.inject_mode === 'always'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                  : 'border-border bg-panel text-low hover:text-normal'
                              }`}
                            >
                              {memory.inject_mode === 'always'
                                ? 'Always inject'
                                : 'On-demand'}
                            </button>
                            {memory.source_cli && (
                              <span className="font-ibm-plex-mono text-[11px] text-low">
                                via {memory.source_cli}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setFormState({
                                  id: memory.id,
                                  slug: memory.slug,
                                  category: memory.category,
                                  inject_mode: memory.inject_mode,
                                  content: memory.content,
                                  rationale: memory.rationale ?? '',
                                });
                                setShowForm(true);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-1 text-[11px] text-normal hover:text-high cursor-pointer"
                            >
                              <PencilSimpleIcon className="h-3 w-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={deleteMutation.isPending}
                              onClick={() => deleteMutation.mutate(memory.id)}
                              className="inline-flex items-center gap-1 rounded border border-border bg-panel px-2 py-1 text-[11px] text-low hover:text-red-300 cursor-pointer"
                            >
                              <TrashIcon className="h-3 w-3" />
                              Delete
                            </button>
                          </div>
                        </div>

                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-high">
                          {memory.content}
                        </p>
                        <MemoryHistory
                          memory={memory}
                          attached={
                            !!resolved?.always_memories.some(
                              (r) => r.memory.id === memory.id
                            )
                          }
                        />
                        {memory.rationale && (
                          <p className="text-[11px] text-low">
                            Why: {memory.rationale}
                          </p>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Inherited stack */}
              {scope === 'project' && filteredInherited.length > 0 && (
                <div className="mt-base flex flex-col gap-2">
                  <div className="text-xs font-medium text-low">
                    Inherited from Global / Ancestor Scopes (override by saving
                    the same slug here)
                  </div>
                  {filteredInherited.map((item) => (
                    <div
                      key={item.memory.id}
                      className="flex flex-col gap-2 rounded border border-border bg-primary p-base"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded border border-border bg-panel px-2 py-0.5 font-ibm-plex-mono text-[11px] text-normal">
                            @[memory:{item.memory.slug}]
                          </span>
                          <span
                            className={`rounded border px-2 py-0.5 text-[11px] ${CATEGORY_BADGE_CLASSES[item.memory.category]}`}
                          >
                            {item.memory.category}
                          </span>
                          <span className="rounded border border-border bg-secondary px-2 py-0.5 text-[11px] text-low">
                            {item.scope_kind}: {item.scope_name}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setFormState({
                              id: null,
                              slug: item.memory.slug,
                              category: item.memory.category,
                              inject_mode: item.memory.inject_mode,
                              content: item.memory.content,
                              rationale: item.memory.rationale ?? '',
                            });
                            setShowForm(true);
                          }}
                          className="rounded border border-border bg-panel px-2 py-1 text-[11px] text-normal hover:text-high cursor-pointer"
                        >
                          Override here
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-normal">
                        {item.memory.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* CLI Prompt Preview Tab */}
          {!isLoading && activeTab === 'preview' && (
            <div className="flex flex-col gap-base">
              <div className="rounded border border-border bg-secondary p-base text-xs text-normal">
                <p className="font-medium text-high">
                  How CLI delivery works at spawn time
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-low">
                  <li>
                    Codex receives this block silently in{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      developer_instructions
                    </span>
                    .
                  </li>
                  <li>
                    Claude Code Captain receives it appended to{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      --agents
                    </span>
                    ; other CLIs receive it appended to their initial turn
                    prompt (with per-session hash caching so unchanged follow-up
                    turns emit 0 extra bytes).
                  </li>
                  <li>
                    Zero{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      CLAUDE.md
                    </span>{' '}
                    or{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      AGENTS.md
                    </span>{' '}
                    files in git worktrees are modified.
                  </li>
                </ul>
              </div>

              {(resolved?.available_on_demand_slugs.length ?? 0) > 0 && (
                <div className="rounded border border-border bg-secondary p-base text-xs">
                  <div className="mb-1 text-low">
                    Available on-demand slugs (reference with{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      @[memory:slug]
                    </span>{' '}
                    or{' '}
                    <span className="font-ibm-plex-mono text-normal">
                      search_memories
                    </span>
                    ):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {resolved?.available_on_demand_slugs.map((slug) => (
                      <span
                        key={slug}
                        className="rounded border border-border bg-panel px-2 py-0.5 font-ibm-plex-mono text-[11px] text-normal"
                      >
                        {slug}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <pre className="overflow-x-auto whitespace-pre-wrap rounded border border-border bg-secondary p-double font-ibm-plex-mono text-xs leading-relaxed text-high">
                {resolved?.rendered_block ||
                  '(No always-injected or attached on-demand memories at this scope yet.)'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MemoryHistory({
  memory,
  attached,
}: {
  memory: ProjectMemory;
  attached: boolean;
}) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ['memories', 'versions', memory.id],
    queryFn: () => memoriesApi.history(memory.id),
    enabled: open,
  });
  return (
    <div className="space-y-1 text-xs text-low">
      <p>
        {memory.source} · {new Date(memory.updated_at).toLocaleString()} ·{' '}
        {memory.category === 'constraint'
          ? 'Explicit owner limit'
          : 'Reference only'}{' '}
        ·{' '}
        {attached
          ? 'Included by default'
          : memory.inject_mode === 'always'
            ? 'Available on request (budget)'
            : 'On request or card mention'}
      </p>
      {memory.possibly_clipped && (
        <p className="text-warning">
          Legacy note may be incomplete. Check its source before relying on it.
        </p>
      )}
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer">Version history</summary>
        {history.isLoading && 'Loading…'}
        {history.isError && 'History unavailable'}
        {history.data?.map((v) => (
          <div className="border-t border-border py-2" key={v.version}>
            <strong>
              {v.recorded} · {v.source} · {v.category} · {v.status} ·{' '}
              {v.inject_mode}
            </strong>
            <p className="whitespace-pre-wrap">{v.content}</p>
            {v.rationale && <p>{v.rationale}</p>}
          </div>
        ))}
      </details>
    </div>
  );
}
