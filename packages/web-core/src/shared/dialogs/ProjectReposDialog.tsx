import { chooseProjectFolder } from './shared/chooseProjectFolder';
import { prepareProjectRepo } from '@/shared/lib/projectFolder';
import { VerificationSettings } from './Verification';
import { useRef, useState } from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PROJECT_ISSUES_SHAPE,
  PROJECT_WORKSPACES_SHAPE,
} from 'shared/remote-types';
import { useShape } from '@/shared/integrations/electric/hooks';
import {
  repoError,
  useProjectRepoDetails,
} from '@/shared/hooks/useProjectRepoDetails';
import { readCardRepos } from '@/shared/lib/cardRepos';
import { RepoRow, repoBadge } from '@/shared/components/RepoRow';
import { FolderOpenIcon, FolderPlusIcon } from '@phosphor-icons/react';
import type { Repo } from 'shared/types';
import { Button } from '@vibe/ui/components/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Alert, AlertDescription } from '@vibe/ui/components/Alert';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { CreateRepoDialog } from '@vibe/ui/components/CreateRepoDialog';
import { defineModal } from '@/shared/lib/modals';
import { projectsApi, repoApi } from '@/shared/lib/api';
import { SettingsDialog } from '@/shared/dialogs/settings/SettingsDialog';
import { FolderPickerDialog } from '@/shared/dialogs/shared/FolderPickerDialog';
import { saveProjectRepoDefaults } from '@/shared/hooks/useProjectRepoDefaults';
import { isDirectRepo } from '@/shared/lib/directFolder';

export interface ProjectReposDialogProps {
  projectId: string;
  projectName: string;
}

/**
 * Link registered repositories or plain Direct Folders to a project.
 * Users can also browse/create a folder right from this dialog and keep
 * branch overrides separate from inherited repository defaults.
 */
const ProjectReposDialogImpl = create<ProjectReposDialogProps>(
  ({ projectId, projectName }) => {
    const modal = useModal();
    const { t } = useTranslation('projects');
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [isAddingFolder, setIsAddingFolder] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const disabled = busy || isAddingFolder;

    const { data: repos = null, error: listError } = useQuery({
      queryKey: ['repos', 'list'],
      queryFn: () => repoApi.list(),
      enabled: modal.visible,
    });
    // Registered repos whose folder vanished from disk.
    const { data: gone = [] } = useQuery({
      queryKey: ['repos', 'missing', repos?.map((r) => r.path)],
      enabled: modal.visible && !!repos?.length,
      queryFn: async () => {
        const checked = await Promise.all(
          (repos ?? []).map(async (r) =>
            (await repoApi.inspect(r.path)).exists ? null : r.id
          )
        );
        return checked.filter((id) => id !== null);
      },
    });
    // Primary repo first.
    const { data: linked, error: linkedError } =
      useProjectRepoDetails(projectId);
    const linkedIds = (linked ?? []).map((d) => d.repo.id);
    const { data: issues } = useShape(PROJECT_ISSUES_SHAPE, {
      project_id: projectId,
    });
    const { data: workspaces } = useShape(PROJECT_WORKSPACES_SHAPE, {
      project_id: projectId,
    });

    const refresh = () =>
      Promise.all(
        [
          ['repos'],
          ['projects', projectId, 'repos'],
          ['workspaceCreateDefaults'],
          ['create-mode-project-bases', projectId],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey }))
      );

    // Never materialize inherited values when linking or reordering repos.
    const syncDefaults = async (changes: Record<string, string> = {}) => {
      const { repos, overrides } =
        await projectsApi.listReposWithBranches(projectId);
      await saveProjectRepoDefaults(
        projectId,
        repos.map((r) => ({
          repo_id: r.id,
          target_branch: changes[r.id] ?? overrides?.[r.id] ?? '',
        }))
      );
    };

    const run = async (change: () => Promise<unknown>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      // Disabling controls while saving drops keyboard focus; give it back.
      const from = document.activeElement as HTMLElement | null;
      const row = from?.closest('li');
      const next = row?.nextElementSibling ?? row?.previousElementSibling;
      const dialog = from?.closest('[role="dialog"]');
      setBusy(true);
      setError(null);
      try {
        await change();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        try {
          await refresh();
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
        setTimeout(() => {
          const near = [row, next, dialog].find((el) => el?.isConnected);
          const target = from?.isConnected
            ? from
            : (near?.querySelector<HTMLElement>('[data-branch-picker]') ??
              near?.querySelector<HTMLElement>('input, button'));
          target?.focus();
        });
      }
    };

    const link = (repoId: string) =>
      run(async () => {
        await projectsApi.linkRepo(projectId, repoId);
        await syncDefaults({ [repoId]: '' });
      });

    const unlink = async (repo: Repo) => {
      const started = new Set(workspaces.map((w) => w.issue_id));
      const cards = issues.filter(
        (i) =>
          !started.has(i.id) &&
          readCardRepos(i.extension_metadata)?.some(
            (r) => r.repo_id === repo.id
          )
      );
      if (cards.length > 0) {
        const answer = await ConfirmDialog.show({
          title: t('projectRepos.unlinkTitle', {
            repo: repo.display_name || repo.name,
          }),
          message: t('projectRepos.unlinkMessage', {
            cards: cards.map((c) => c.simple_id).join(', '),
          }),
          confirmText: t('projectRepos.unlinkConfirm'),
          cancelText: t('createProjectDialog.cancel'),
        });
        if (answer !== 'confirmed') return;
      }
      await run(async () => {
        await projectsApi.unlinkRepo(projectId, repo.id);
        await syncDefaults();
      });
    };

    const linkNewlyAddedRepo = async (newRepo: Repo, override?: string) => {
      await projectsApi.linkRepo(projectId, newRepo.id);
      if (override !== undefined)
        await syncDefaults({ [newRepo.id]: override });
      await refresh();
    };

    const handleBrowseFolder = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      setIsAddingFolder(true);
      setError(null);
      try {
        const selection = await chooseProjectFolder(
          t('createProjectDialog.browseTitle'),
          t('createProjectDialog.browseDescription'),
          Object.fromEntries((linked ?? []).map((d) => [d.repo.id, d.override]))
        );
        if (!selection) return;
        const { repo, override } = await prepareProjectRepo(
          selection.path,
          selection.branch
        );
        if (linkedIds.includes(repo.id)) {
          await syncDefaults({ [repo.id]: override });
          await refresh();
        } else {
          await linkNewlyAddedRepo(repo, override);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        busyRef.current = false;
        setIsAddingFolder(false);
      }
    };

    const handleCreateFolder = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      setIsAddingFolder(true);
      setError(null);
      try {
        await CreateRepoDialog.show({
          onBrowseForPath: async (currentPath) =>
            FolderPickerDialog.show({
              title: 'Chọn thư mục cha',
              description: 'Chọn nơi lưu thư mục mới',
              value: currentPath,
            }),
          onCreateRepo: async ({ parentPath, folderName }) => {
            const created = await repoApi.init({
              parent_path: parentPath,
              folder_name: folderName,
              init_git: true,
            });
            await linkNewlyAddedRepo(created);
          },
        });
      } finally {
        busyRef.current = false;
        setIsAddingFolder(false);
      }
    };

    const handleConvertDirectToGit = async (repo: Repo) => {
      const displayName = repo.display_name || repo.name;
      const confirmed = await ConfirmDialog.show({
        title: t('projectRepos.initGitTitle', { repo: displayName }),
        message: t('projectRepos.initGitMessage', { path: repo.path }),
        confirmText: t('common:cardRepos.initGit'),
        cancelText: t('createProjectDialog.cancel'),
      });
      if (confirmed !== 'confirmed') return;

      await run(async () => {
        await repoApi.register({
          path: repo.path,
          display_name: repo.display_name,
          mode: 'init_git',
          default_target_branch: 'main',
        });
        await syncDefaults({ [repo.id]: '' });
      });
    };

    const close = () => {
      if (disabled) return;
      modal.resolve();
      modal.hide();
    };

    return (
      <Dialog
        className="max-w-[720px]"
        open={modal.visible}
        onOpenChange={(open) => !open && close()}
        uncloseable={disabled}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('projectRepos.title', 'Repositories for {{name}}', {
                name: projectName,
              })}
            </DialogTitle>
            <DialogDescription>
              {t('projectRepos.description')}
            </DialogDescription>
          </DialogHeader>
          <VerificationSettings projectId={projectId} />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void handleBrowseFolder()}
              className="gap-1.5"
            >
              <FolderOpenIcon className="size-3.5" weight="bold" />
              <span>{t('createProjectDialog.browse')}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void handleCreateFolder()}
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-3.5" weight="bold" />
              <span>{t('createProjectDialog.createNew')}</span>
            </Button>
          </div>

          {(error || listError || linkedError) && (
            <Alert variant="destructive">
              <AlertDescription>
                {error || (listError ?? linkedError)?.message}
              </AlertDescription>
            </Alert>
          )}

          {!linked ? (
            !linkedError && (
              <p className="text-sm text-low">{t('projectRepos.loading')}</p>
            )
          ) : (
            <>
              <p className="text-xs text-low" aria-live="polite">
                {t('projectRepos.linkedCount', { count: linked.length })}
              </p>
              {linked.length === 0 && (
                <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-low">
                  {t('projectRepos.noneLinked')}
                </p>
              )}
              {linked.length > 0 && (
                <ul className="shrink-0 divide-y divide-border/60 overflow-hidden rounded-xl border border-border">
                  {linked.map((d, index) => (
                    <RepoRow
                      key={d.repo.id}
                      row={{ ...d, path: d.repo.path }}
                      primary={linked.length > 1 ? index === 0 : undefined}
                      disabled={disabled}
                      onBranch={(branch) =>
                        void run(() => syncDefaults({ [d.repo.id]: branch }))
                      }
                      onPrimary={() =>
                        void run(async () => {
                          await projectsApi.setPrimaryRepo(
                            projectId,
                            d.repo.id
                          );
                        })
                      }
                      onRemove={() => void unlink(d.repo)}
                      onInitGit={() => void handleConvertDirectToGit(d.repo)}
                    />
                  ))}
                </ul>
              )}
            </>
          )}

          {repos?.length === 0 ? (
            <div className="space-y-2 text-sm text-low">
              <p>{t('projectRepos.none')}</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  close();
                  SettingsDialog.show({ initialSection: 'repos' });
                }}
              >
                {t('projectRepos.openSettings')}
              </Button>
            </div>
          ) : (
            repos && (
              <fieldset className="min-w-0 space-y-2">
                <legend className="text-sm font-semibold text-high">
                  {t('projectRepos.catalog')}
                </legend>
                <p className="text-xs text-low">
                  {t('projectRepos.catalogHint')}
                </p>
                <ul className="max-h-60 divide-y divide-border/60 overflow-auto rounded-xl border border-border">
                  {repos.map((repo) => {
                    const isLinked = linkedIds.includes(repo.id);
                    const direct = isDirectRepo(repo);
                    return (
                      <li key={repo.id}>
                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-secondary/40">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-brand"
                            checked={isLinked}
                            disabled={disabled || !linked}
                            onChange={() =>
                              void (isLinked ? unlink(repo) : link(repo.id))
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-high">
                                {repo.display_name || repo.name}
                              </span>
                              <span
                                className={
                                  direct ? repoBadge.direct : repoBadge.git
                                }
                              >
                                {direct
                                  ? t('common:cardRepos.direct')
                                  : repo.default_target_branch || 'Git'}
                              </span>
                              {gone.includes(repo.id) && (
                                <span className={repoBadge.error}>
                                  {t('projectRepos.missingFolder')}
                                </span>
                              )}
                            </span>
                            <span className="block break-all font-mono text-[11px] text-low">
                              {repo.path}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs text-low">
                            {isLinked
                              ? t('projectRepos.linked')
                              : t('projectRepos.notLinked')}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            )
          )}

          <DialogFooter className="items-center gap-2">
            <p className="mr-auto text-xs text-low">
              {linked?.some((d) => repoError(d, d.branch))
                ? t('projectRepos.fixFirst')
                : t('projectRepos.appliesNext')}
            </p>
            <Button onClick={close} disabled={disabled}>
              {t('projectRepos.done', 'Done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const ProjectReposDialog = defineModal<ProjectReposDialogProps, void>(
  ProjectReposDialogImpl
);
