import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ClockCounterClockwiseIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  SpinnerIcon,
} from '@phosphor-icons/react';
import { Input } from '@vibe/ui/components/Input';
import { Label } from '@vibe/ui/components/Label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Alert, AlertDescription } from '@vibe/ui/components/Alert';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { projectsApi, repoApi } from '@/shared/lib/api';
import { create, useModal } from '@ebay/nice-modal-react';
import { useTranslation } from 'react-i18next';
import { defineModal } from '@/shared/lib/modals';
import { useShape } from '@/shared/integrations/electric/hooks';
import {
  PROJECTS_SHAPE,
  PROJECT_MUTATION,
  type Project,
} from 'shared/remote-types';
import { getRandomPresetColor, PRESET_COLORS } from '@/shared/lib/colors';
import { ColorPicker } from '@/shared/components/ui-new/containers/ColorPickerContainer';
import { FolderPickerDialog } from '@/shared/dialogs/shared/FolderPickerDialog';
import { saveProjectRepoDefaults } from '@/shared/hooks/useProjectRepoDefaults';
import {
  DIRECT_FOLDER_BRANCH,
  isDirectFolderBranch,
  isDirectRepo,
} from '@/shared/lib/directFolder';
import { RepoRow, type RepoRowData } from '@/shared/components/RepoRow';
import { repoError } from '@/shared/hooks/useProjectRepoDetails';
import { CreateRepoDialog } from '@vibe/ui/components/CreateRepoDialog';
import { cn } from '@/shared/lib/utils';

export type CreateProjectDialogProps = {
  /** ADR-015: when set, the new project is created as a child board of the
   * given parent id (parent_id = parentId). Omit for a top-level project. */
  parentId?: string;
};

export type CreateProjectResult = {
  action: 'created' | 'canceled';
  project?: Project;
};

interface Entry extends RepoRowData {
  /** Plain folder the user asked to `git init` on create. */
  initGit: boolean;
}

const rowError = (e: Entry) =>
  repoError({ ...e, repo: undefined as never }, e.branch);

async function inspectEntry(path: string): Promise<Entry> {
  const info = await repoApi.inspect(path);
  const branches = info.branches.filter((b) => !b.is_remote).map((b) => b.name);
  const saved = info.existing_repo?.default_target_branch?.trim();
  return {
    path: info.path,
    name: info.name,
    isGit: info.is_git_repo,
    branches,
    branch: !info.is_git_repo
      ? DIRECT_FOLDER_BRANCH
      : saved || info.default_branch || branches[0] || 'main',
    missing: !info.exists,
    initGit: false,
  };
}

const sourceButton =
  'flex items-center justify-center gap-1 rounded-lg border border-border/80 bg-secondary/40 px-2 py-2 text-[11px] font-medium text-high hover:bg-secondary/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50';

const CreateProjectDialogImpl = create<CreateProjectDialogProps>(
  ({ parentId }) => {
    const modal = useModal();
    const { t } = useTranslation('projects');
    const queryClient = useQueryClient();

    const [name, setName] = useState('');
    const [nameTouched, setNameTouched] = useState(false);
    const [color, setColor] = useState<string>(() => getRandomPresetColor());
    const [error, setError] = useState<string | null>(null);
    const [isCreating, setIsCreating] = useState(false);

    // Index 0 is the primary repo.
    const [entries, setEntries] = useState<Entry[]>([]);
    const [showRecent, setShowRecent] = useState(false);
    const [isInspecting, setIsInspecting] = useState(false);

    const { data: repos = [] } = useQuery({
      queryKey: ['repos', 'list'],
      queryFn: () => repoApi.list(),
      enabled: modal.visible && !parentId,
    });

    const params = useMemo(() => ({}), []);
    const { insert, error: syncError } = useShape(PROJECTS_SHAPE, params, {
      mutation: PROJECT_MUTATION,
    });

    useEffect(() => {
      if (modal.visible) {
        setName('');
        setNameTouched(false);
        setColor(getRandomPresetColor());
        setError(null);
        setIsCreating(false);
        setEntries([]);
        setShowRecent(false);
        setIsInspecting(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [modal.visible]);

    useEffect(() => {
      if (syncError) {
        setError(syncError.message || 'Failed to create project');
        setIsCreating(false);
      }
    }, [syncError]);

    const addPath = useCallback(
      async (path: string) => {
        setError(null);
        setIsInspecting(true);
        try {
          const entry = await inspectEntry(path);
          setEntries((prev) =>
            prev.some((e) => e.path === entry.path) ? prev : [...prev, entry]
          );
          if (!nameTouched) setName((current) => current || entry.name);
          setShowRecent(false);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setIsInspecting(false);
        }
      },
      [nameTouched]
    );

    const handleBrowseFolder = useCallback(async () => {
      const path = await FolderPickerDialog.show({
        title: t('createProjectDialog.browseTitle'),
        description: t('createProjectDialog.browseDescription'),
      });
      if (path) await addPath(path);
    }, [addPath]);

    const handleCreateFolder = useCallback(async () => {
      await CreateRepoDialog.show({
        onBrowseForPath: async (currentPath) =>
          FolderPickerDialog.show({
            title: t('createProjectDialog.pickParentTitle'),
            description: t('createProjectDialog.pickParentDescription'),
            value: currentPath,
          }),
        allowPlainFolder: true,
        onCreateRepo: async ({ parentPath, folderName, initGit }) => {
          const created = await repoApi.init({
            parent_path: parentPath,
            folder_name: folderName,
            init_git: initGit,
          });
          void queryClient.invalidateQueries({ queryKey: ['repos'] });
          await addPath(created.path);
        },
      });
    }, [addPath, queryClient]);

    const validateName = (value: string): string | null => {
      const trimmedValue = value.trim();
      if (!trimmedValue) return t('createProjectDialog.nameRequired');
      if (trimmedValue.length < 2) return t('createProjectDialog.nameTooShort');
      if (trimmedValue.length > 100)
        return t('createProjectDialog.nameTooLong');
      return null;
    };

    const hasRepoError = entries.some((e) => rowError(e) !== null);

    const handleCreate = async () => {
      const nameError = validateName(name);
      if (nameError) {
        setError(nameError);
        return;
      }
      if (hasRepoError) return;

      setError(null);
      setIsCreating(true);

      try {
        const linked: { repo_id: string; target_branch: string }[] = [];
        for (const entry of entries) {
          const direct = isDirectFolderBranch(entry.branch) && !entry.initGit;
          const branch = entry.initGit ? 'main' : entry.branch;
          const registered = await repoApi.register({
            path: entry.path,
            mode: entry.initGit ? 'init_git' : direct ? 'direct' : 'git',
            default_target_branch: branch,
          });
          linked.push({ repo_id: registered.id, target_branch: branch });
        }
        if (linked.length > 0) {
          void queryClient.invalidateQueries({ queryKey: ['repos'] });
        }

        const { data: project, persisted } = insert({
          name: name.trim(),
          color,
          ...(parentId ? { parent_id: parentId } : {}),
        });

        const persistedProject = await persisted;
        const createdId = (persistedProject ?? project)?.id;
        if (linked.length > 0 && createdId) {
          // Link order is the stored order: the first one is primary.
          for (const repo of linked) {
            await projectsApi.linkRepo(createdId, repo.repo_id);
          }
          await saveProjectRepoDefaults(createdId, linked);
          void queryClient.invalidateQueries({
            queryKey: ['projects', createdId, 'repos'],
          });
        }

        modal.resolve({
          action: 'created',
          project: persistedProject ?? project,
        } as CreateProjectResult);
        modal.hide();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to create project'
        );
        setIsCreating(false);
      }
    };

    const handleCancel = () => {
      modal.resolve({ action: 'canceled' } as CreateProjectResult);
      modal.hide();
    };

    const handleOpenChange = (open: boolean) => {
      if (isCreating) return;
      if (!open) handleCancel();
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && name.trim() && !isCreating) {
        e.preventDefault();
        void handleCreate();
      }
    };

    return (
      <Dialog
        open={modal.visible}
        onOpenChange={handleOpenChange}
        hideCloseButton
        style={{ maxWidth: 640 }}
        className="rounded-2xl p-6"
      >
        <DialogContent className="w-full gap-4 max-h-[86vh] overflow-y-auto">
          <DialogHeader className="w-full items-center space-y-2 text-center sm:text-center">
            <div
              className="mx-auto flex h-11 w-11 items-center justify-center rounded-full"
              style={{
                backgroundColor: `hsl(${color} / 0.14)`,
                color: `hsl(${color})`,
                boxShadow: `inset 0 0 0 1px hsl(${color} / 0.35)`,
              }}
            >
              <FolderIcon className="size-5" weight="duotone" />
            </div>
            <DialogTitle className="text-base font-semibold leading-snug text-high">
              {parentId
                ? t('createProjectDialog.titleChildBoard', 'Create child board')
                : t('createProjectDialog.title', 'Tạo project mới')}
            </DialogTitle>
            <DialogDescription className="mx-auto max-w-[390px] text-center text-xs leading-relaxed text-low">
              {parentId
                ? t(
                    'createProjectDialog.descriptionChildBoard',
                    'Create a new child board under this project.'
                  )
                : t(
                    'createProjectDialog.description',
                    'Đặt tên, chọn thư mục làm việc ngay tại đây — hỗ trợ cả Git Repo + chọn Branch lẫn Folder trực tiếp (không cần Git).'
                  )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* Project Name + Color */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="project-name"
                  className="text-xs font-medium text-normal"
                >
                  {t('createProjectDialog.nameLabel', 'Tên project')}
                </Label>
                {!parentId && (
                  <span className="text-[11px] text-low">
                    {t(
                      'createProjectDialog.autoNameHint',
                      'Tự điền theo tên thư mục nếu trống'
                    )}
                  </span>
                )}
              </div>
              <div className="relative">
                <Input
                  id="project-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameTouched(e.target.value.trim().length > 0);
                    setError(null);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={t(
                    'createProjectDialog.namePlaceholder',
                    'Nhập tên project...'
                  )}
                  maxLength={100}
                  autoFocus
                  disabled={isCreating}
                  className="h-10 rounded-xl border-border/80 bg-secondary/40 pl-3.5 pr-11 text-sm"
                />
                <ColorPicker
                  value={color}
                  onChange={setColor}
                  colors={PRESET_COLORS}
                  disabled={isCreating}
                  align="end"
                  side="bottom"
                >
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 cursor-pointer rounded-full ring-1 ring-white/20 transition-transform hover:scale-110 disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ backgroundColor: `hsl(${color})` }}
                    disabled={isCreating}
                    aria-label={t(
                      'createProjectDialog.selectColor',
                      'Màu nhận diện'
                    )}
                    title={t(
                      'createProjectDialog.selectColor',
                      'Màu nhận diện'
                    )}
                  />
                </ColorPicker>
              </div>
            </div>

            {!parentId && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-normal">
                    {t('createProjectDialog.sourceLabel')}
                  </span>
                  <span className="text-[11px] text-low">
                    {entries.length === 0
                      ? t('createProjectDialog.noneLinked')
                      : t('createProjectDialog.linkedCount', {
                          count: entries.length,
                        })}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  <button
                    type="button"
                    onClick={() => void handleBrowseFolder()}
                    disabled={isCreating || isInspecting}
                    className={cn(
                      sourceButton,
                      entries.length > 0 && 'border-brand/50 !bg-brand/15'
                    )}
                  >
                    {isInspecting ? (
                      <SpinnerIcon className="size-3.5 animate-spin" />
                    ) : (
                      <FolderOpenIcon className="size-3.5" weight="bold" />
                    )}
                    {t('createProjectDialog.browse')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateFolder()}
                    disabled={isCreating || isInspecting}
                    className={sourceButton}
                  >
                    <FolderPlusIcon className="size-3.5" weight="bold" />
                    {t('createProjectDialog.createNew')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowRecent((v) => !v)}
                    disabled={isCreating || repos.length === 0}
                    aria-expanded={showRecent}
                    className={sourceButton}
                  >
                    <ClockCounterClockwiseIcon
                      className="size-3.5"
                      weight="bold"
                    />
                    {t('createProjectDialog.recent', { count: repos.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEntries([])}
                    disabled={isCreating}
                    aria-pressed={entries.length === 0}
                    className={cn(
                      sourceButton,
                      entries.length === 0 && 'border-brand/50 !bg-brand/15'
                    )}
                  >
                    {t('createProjectDialog.later')}
                  </button>
                </div>

                {showRecent && (
                  <div className="max-h-44 divide-y divide-border/50 overflow-y-auto rounded-xl border border-border/80 bg-secondary/50">
                    {repos
                      .filter((r) => !entries.some((e) => e.path === r.path))
                      .map((repo) => (
                        <button
                          key={repo.id}
                          type="button"
                          onClick={() => void addPath(repo.path)}
                          className="block w-full px-3 py-2 text-left hover:bg-secondary/90"
                        >
                          <span className="block truncate text-xs font-semibold text-high">
                            {repo.display_name || repo.name}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-low">
                            {repo.path}
                          </span>
                        </button>
                      ))}
                  </div>
                )}

                {entries.length > 0 && (
                  <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border">
                    {entries.map((entry, index) => {
                      const patch = (next: Partial<Entry>) =>
                        setEntries((prev) =>
                          prev.map((e) =>
                            e.path === entry.path ? { ...e, ...next } : e
                          )
                        );
                      return (
                        <RepoRow
                          key={entry.path}
                          row={entry}
                          primary={entries.length > 1 ? index === 0 : undefined}
                          disabled={isCreating}
                          onBranch={(branch) => patch({ branch })}
                          onPrimary={() =>
                            setEntries((prev) => [
                              entry,
                              ...prev.filter((e) => e.path !== entry.path),
                            ])
                          }
                          onRemove={() =>
                            setEntries((prev) =>
                              prev.filter((e) => e.path !== entry.path)
                            )
                          }
                          onInitGit={() =>
                            patch({
                              initGit: true,
                              isGit: true,
                              branch: 'main',
                              branches: ['main'],
                            })
                          }
                        />
                      );
                    })}
                  </ul>
                )}

                {entries.some(
                  (e) => e.branch === DIRECT_FOLDER_BRANCH && !e.initGit
                ) && (
                  <p className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-300">
                    {t('createProjectDialog.directSerial')}
                  </p>
                )}

                {entries.length === 0 && (
                  <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-low">
                    {t('createProjectDialog.emptyHint')}
                  </p>
                )}

                {repos.some((r) => !entries.some((e) => e.path === r.path)) && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-low">
                      {t('createProjectDialog.quickAdd')}
                    </p>
                    <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto p-1">
                      {repos
                        .filter((r) => !entries.some((e) => e.path === r.path))
                        .map((repo) => (
                          <button
                            key={repo.id}
                            type="button"
                            disabled={isCreating || isInspecting}
                            onClick={(e) => {
                              // The chip goes away; keep focus in the group.
                              const group = e.currentTarget.parentElement;
                              const next =
                                e.currentTarget.nextElementSibling ??
                                e.currentTarget.previousElementSibling;
                              void addPath(repo.path).then(() =>
                                setTimeout(() =>
                                  (next?.isConnected
                                    ? (next as HTMLElement)
                                    : group
                                        ?.closest('[role="dialog"]')
                                        ?.querySelector('input')
                                  )?.focus()
                                )
                              );
                            }}
                            className={sourceButton}
                          >
                            + {repo.display_name || repo.name}
                            {isDirectRepo(repo) && ' (Folder)'}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {(error || syncError) && (
              <Alert variant="destructive">
                <AlertDescription>
                  {error || syncError?.message}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <DialogFooter>
            <button
              type="button"
              onClick={handleCancel}
              disabled={isCreating}
              className={cn(sourceButton, 'px-4')}
            >
              {t('createProjectDialog.cancel')}
            </button>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={isCreating || !name.trim() || hasRepoError}
              className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-on-brand disabled:opacity-50"
            >
              {isCreating
                ? t('createProjectDialog.creating')
                : entries.length > 0
                  ? t('createProjectDialog.createWithRepos', {
                      count: entries.length,
                    })
                  : t('createProjectDialog.createButton')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const CreateProjectDialog = defineModal<
  CreateProjectDialogProps,
  CreateProjectResult
>(CreateProjectDialogImpl);
