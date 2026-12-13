import { VerificationSettings } from './Verification';
import { useCallback, useEffect, useState } from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
} from '@phosphor-icons/react';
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
import {
  getProjectRepoDefaults,
  saveProjectRepoDefaults,
} from '@/shared/hooks/useProjectRepoDefaults';
import {
  DIRECT_FOLDER_BRANCH,
  isDirectFolderBranch,
  isDirectRepo,
} from '@/shared/lib/directFolder';

export interface ProjectReposDialogProps {
  projectId: string;
  projectName: string;
}

/**
 * Link registered repositories or plain Direct Folders to a project.
 * Users can also browse/create a folder right from this dialog and keep
 * `PROJECT_REPO_DEFAULTS` in sync so the first card runs immediately.
 */
const ProjectReposDialogImpl = create<ProjectReposDialogProps>(
  ({ projectId, projectName }) => {
    const modal = useModal();
    const { t } = useTranslation('projects');
    const queryClient = useQueryClient();
    const [repos, setRepos] = useState<Repo[] | null>(null);
    const [linked, setLinked] = useState<string[]>([]);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [isAddingFolder, setIsAddingFolder] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
      try {
        const [all, mine] = await Promise.all([
          repoApi.list(),
          projectsApi.listRepos(projectId),
        ]);
        setRepos(all);
        setLinked(mine.map((r) => r.id));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setRepos([]);
      }
    }, [projectId]);

    useEffect(() => {
      void load();
    }, [load]);

    const syncDefaultsForLinkedRepos = useCallback(
      async (nextLinkedIds: string[], catalog: Repo[]) => {
        try {
          const existing = await getProjectRepoDefaults(projectId);
          const repoMap = new Map(catalog.map((r) => [r.id, r]));
          const branchByRepoId = new Map(
            (existing ?? []).map((d) => [d.repo_id, d.target_branch])
          );
          const nextDefaults = nextLinkedIds
            .map((id) => {
              const repo = repoMap.get(id);
              if (!repo) return null;
              const prevBranch = branchByRepoId.get(id);
              const targetBranch =
                !isDirectRepo(repo) &&
                prevBranch &&
                isDirectFolderBranch(prevBranch)
                  ? repo.default_target_branch || 'main'
                  : (prevBranch ?? repo.default_target_branch ?? 'main');
              return {
                repo_id: id,
                target_branch: targetBranch,
              };
            })
            .filter(
              (item): item is { repo_id: string; target_branch: string } =>
                Boolean(item)
            );
          await saveProjectRepoDefaults(projectId, nextDefaults);
        } catch (err) {
          console.warn(
            '[ProjectReposDialog] Failed to sync project repo defaults:',
            err
          );
        }
      },
      [projectId]
    );

    const toggle = async (repoId: string, link: boolean) => {
      setBusyId(repoId);
      setError(null);
      try {
        if (link) await projectsApi.linkRepo(projectId, repoId);
        else await projectsApi.unlinkRepo(projectId, repoId);
        const nextLinked = link
          ? linked.includes(repoId)
            ? linked
            : [...linked, repoId]
          : linked.filter((id) => id !== repoId);
        setLinked(nextLinked);
        if (repos) {
          await syncDefaultsForLinkedRepos(nextLinked, repos);
        }
        void queryClient.invalidateQueries({
          queryKey: ['projects', projectId, 'repos'],
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusyId(null);
      }
    };

    const linkNewlyAddedRepo = useCallback(
      async (newRepo: Repo) => {
        await projectsApi.linkRepo(projectId, newRepo.id);
        const nextCatalog = [
          ...(repos ?? []).filter((r) => r.id !== newRepo.id),
          newRepo,
        ];
        const nextLinked = linked.includes(newRepo.id)
          ? linked
          : [...linked, newRepo.id];
        setRepos(nextCatalog);
        setLinked(nextLinked);
        await syncDefaultsForLinkedRepos(nextLinked, nextCatalog);
        void queryClient.invalidateQueries({ queryKey: ['repos'] });
        void queryClient.invalidateQueries({
          queryKey: ['projects', projectId, 'repos'],
        });
      },
      [linked, projectId, queryClient, repos, syncDefaultsForLinkedRepos]
    );

    const handleBrowseFolder = useCallback(async () => {
      setError(null);
      const selectedPath = await FolderPickerDialog.show({
        title: 'Chọn thư mục cho Project',
        description:
          'Chọn Git Repo có sẵn hoặc thư mục thường trên máy để làm trực tiếp.',
      });
      if (!selectedPath) return;

      setIsAddingFolder(true);
      try {
        const inspected = await repoApi.inspect(selectedPath);
        const registered = await repoApi.register({
          path: inspected.path,
          mode: inspected.is_git_repo ? 'git' : 'direct',
          default_target_branch: inspected.is_git_repo
            ? (inspected.default_branch ?? 'main')
            : DIRECT_FOLDER_BRANCH,
        });
        await linkNewlyAddedRepo(registered);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setIsAddingFolder(false);
      }
    }, [linkNewlyAddedRepo]);

    const handleCreateFolder = useCallback(async () => {
      setError(null);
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
    }, [linkNewlyAddedRepo]);

    const handleConvertDirectToGit = useCallback(
      async (repo: Repo) => {
        const displayName = repo.display_name || repo.name;
        const confirmed = await ConfirmDialog.show({
          title: `Khởi tạo Git cho "${displayName}"?`,
          message: `HiveKanban sẽ chạy git init ngay tại thư mục "${repo.path}", tạo commit khởi tạo giữ nguyên toàn bộ tệp hiện có và chuyển Project sang chế độ Git Worktree (nhánh đích main) cho các thẻ tiếp theo.`,
          confirmText: 'Khởi tạo Git',
          cancelText: 'Huỷ',
        });
        if (confirmed !== 'confirmed') return;

        setBusyId(repo.id);
        setError(null);
        try {
          const updated = await repoApi.register({
            path: repo.path,
            display_name: repo.display_name,
            mode: 'init_git',
            default_target_branch: 'main',
          });
          const nextCatalog = (repos ?? []).map((r) =>
            r.id === updated.id ? updated : r
          );
          setRepos(nextCatalog);
          await syncDefaultsForLinkedRepos(linked, nextCatalog);
          void queryClient.invalidateQueries({ queryKey: ['repos'] });
          void queryClient.invalidateQueries({
            queryKey: ['projects', projectId, 'repos'],
          });
          void queryClient.invalidateQueries({
            queryKey: ['workspaceCreateDefaults'],
          });
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusyId(null);
        }
      },
      [linked, projectId, queryClient, repos, syncDefaultsForLinkedRepos]
    );

    const close = () => {
      modal.resolve();
      modal.hide();
    };

    return (
      <Dialog open={modal.visible} onOpenChange={(open) => !open && close()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t('projectRepos.title', 'Repositories for {{name}}', {
                name: projectName,
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'projectRepos.description',
                "The captain and card-launched workspaces start work in the project's first linked repository or direct folder."
              )}
            </DialogDescription>
          </DialogHeader>
          <VerificationSettings projectId={projectId} />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={isAddingFolder}
              onClick={() => void handleBrowseFolder()}
              className="gap-1.5"
            >
              <FolderOpenIcon className="size-3.5" weight="bold" />
              <span>Chọn thư mục / Repo</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isAddingFolder}
              onClick={() => void handleCreateFolder()}
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-3.5" weight="bold" />
              <span>Tạo thư mục mới</span>
            </Button>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {repos === null ? (
            <p className="text-sm text-low">
              {t('projectRepos.loading', 'Loading…')}
            </p>
          ) : repos.length === 0 ? (
            <div className="space-y-2 text-sm text-low">
              <p>
                {t('projectRepos.none', 'No repositories are registered yet.')}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  close();
                  SettingsDialog.show({ initialSection: 'repos' });
                }}
              >
                {t('projectRepos.openSettings', 'Add one in Settings')}
              </Button>
            </div>
          ) : (
            <ul className="max-h-80 divide-y divide-border/60 overflow-auto rounded-sm border border-border">
              {repos.map((repo) => {
                const isLinked = linked.includes(repo.id);
                const order = linked.indexOf(repo.id);
                const direct = isDirectRepo(repo);
                return (
                  <li key={repo.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-secondary/40">
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4"
                        checked={isLinked}
                        disabled={busyId !== null || isAddingFolder}
                        onChange={(e) => void toggle(repo.id, e.target.checked)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-high">
                            {repo.display_name || repo.name}
                          </span>
                          {direct ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                              <FolderOpenIcon
                                className="size-2.5"
                                weight="bold"
                              />
                              <span>Trực tiếp</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                              <GitBranchIcon
                                className="size-2.5"
                                weight="bold"
                              />
                              <span>{repo.default_target_branch || 'Git'}</span>
                            </span>
                          )}
                          {order === 0 && (
                            <span className="text-xs text-brand">
                              {t('projectRepos.primary', 'primary')}
                            </span>
                          )}
                        </span>
                        <span className="block truncate font-mono text-xs text-low">
                          {repo.path}
                        </span>
                      </span>
                      {direct && (
                        <button
                          type="button"
                          disabled={busyId !== null || isAddingFolder}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleConvertDirectToGit(repo);
                          }}
                          title="Chạy git init giữ nguyên toàn bộ file và chuyển sang chế độ Git Worktree"
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <GitBranchIcon className="size-3" weight="bold" />
                          <span>Khởi tạo Git</span>
                        </button>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          <DialogFooter>
            <Button onClick={close}>{t('projectRepos.done', 'Done')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const ProjectReposDialog = defineModal<ProjectReposDialogProps, void>(
  ProjectReposDialogImpl
);
