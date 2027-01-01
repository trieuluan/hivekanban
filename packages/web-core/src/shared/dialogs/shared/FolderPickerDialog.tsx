import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@vibe/ui/components/Button';
import { Input } from '@vibe/ui/components/Input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Alert, AlertDescription } from '@vibe/ui/components/Alert';
import {
  AlertCircle,
  ChevronUp,
  File,
  Folder,
  FolderOpen,
  Home,
  Search,
} from 'lucide-react';
import {
  fileSystemApi,
  repoApi,
  type InspectFolderResponse,
} from '@/shared/lib/api';
import { DirectoryEntry, DirectoryListResponse } from 'shared/types';
import { create, useModal } from '@ebay/nice-modal-react';
import { defineModal } from '@/shared/lib/modals';

import { TargetBranchPicker } from '@/shared/components/TargetBranchPicker';
import {
  branchOptions,
  type BranchOptions,
} from '@/shared/hooks/useProjectRepoDetails';
import { folderDefault } from '@/shared/lib/projectFolder';

export interface FolderPickerDialogProps {
  projectOverrides?: Record<string, string | undefined>;
  onProjectBranch?: (branch: string) => void;
  value?: string;
  title?: string;
  description?: string;
}

const FolderPickerDialogImpl = create<FolderPickerDialogProps>(
  ({
    onProjectBranch,
    projectOverrides,
    value = '',
    title = 'Select Folder',
    description = 'Choose a folder for your project',
  }) => {
    const modal = useModal();
    const { t } = useTranslation('common');
    const [currentPath, setCurrentPath] = useState<string>('');
    const [entries, setEntries] = useState<DirectoryEntry[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [manualPath, setManualPath] = useState(value);
    const [searchTerm, setSearchTerm] = useState('');

    const navigation = useRef(0);
    const [preview, setPreview] = useState<{
      path: string;
      info?: InspectFolderResponse;
      options?: BranchOptions;
      choice?: string;
      error?: string;
    }>();
    const choice = preview?.choice ?? '';
    const candidate = manualPath.trim() || currentPath;
    const previewReady = preview?.path === candidate;
    const inspectProject = Boolean(onProjectBranch) && modal.visible;
    const pending = inspectProject && (!previewReady || loading);
    useEffect(() => {
      setPreview(undefined);
      if (!inspectProject || !candidate) return;
      let active = true;
      const timer = setTimeout(async () => {
        try {
          const info = await repoApi.inspect(candidate);
          if (active)
            setPreview({
              path: candidate,
              info,
              options: branchOptions(info.branches),
              choice: info.existing_repo
                ? projectOverrides?.[info.existing_repo.id]
                : undefined,
            });
        } catch (err) {
          if (active) setPreview({ path: candidate, error: String(err) });
        }
      }, 180);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [candidate, inspectProject, projectOverrides]);
    const info = previewReady && inspectProject ? preview?.info : undefined;

    const filteredEntries = useMemo(() => {
      if (!searchTerm.trim()) return entries;
      return entries.filter((entry) =>
        entry.name.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }, [entries, searchTerm]);

    const loadDirectory = useCallback(
      async (path?: string) => {
        const token = ++navigation.current;
        setLoading(true);
        setError('');

        try {
          const result: DirectoryListResponse = await fileSystemApi.list(path);

          if (token !== navigation.current) return;
          // Ensure result exists and has the expected structure
          if (!result || typeof result !== 'object') {
            throw new Error('Invalid response from file system API');
          }
          // Safely access entries, ensuring it's an array
          const entries = Array.isArray(result.entries) ? result.entries : [];
          setEntries(entries);
          const newPath = result.current_path || '';
          setCurrentPath(newPath);
          // Project branch previews must follow the displayed folder, including Home.
          if (path || onProjectBranch) {
            setManualPath(newPath);
          }
        } catch (err) {
          if (token !== navigation.current) return;
          setError(
            err instanceof Error ? err.message : 'Failed to load directory'
          );
          // Reset entries to empty array on error
          setEntries([]);
        } finally {
          if (token === navigation.current) setLoading(false);
        }
      },
      [onProjectBranch]
    );

    useEffect(() => {
      if (modal.visible) {
        setManualPath(value);
        loadDirectory(onProjectBranch && value ? value : undefined);
      }
    }, [modal.visible, value, loadDirectory, onProjectBranch]);

    const handleFolderClick = (entry: DirectoryEntry) => {
      if (entry.is_directory) {
        setSearchTerm('');
        loadDirectory(entry.path);
        setManualPath(entry.path); // Auto-populate the manual path field
      }
    };

    const handleParentDirectory = () => {
      const parentPath = currentPath.split('/').slice(0, -1).join('/');
      const newPath = parentPath || '/';
      loadDirectory(newPath);
      setManualPath(newPath);
    };

    const handleHomeDirectory = () => {
      loadDirectory();
    };

    const handleManualPathChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      navigation.current++;
      setLoading(false);
      setManualPath(e.target.value);
    };

    const handleManualPathSubmit = () => {
      loadDirectory(manualPath);
    };

    const handleSelectCurrent = () => {
      const selectedPath = onProjectBranch
        ? currentPath
        : manualPath || currentPath;
      if (onProjectBranch)
        onProjectBranch(
          info?.is_git_repo && candidate === currentPath ? choice : ''
        );
      modal.resolve(selectedPath);
      modal.hide();
    };

    const handleSelectManual = () => {
      onProjectBranch?.(info?.is_git_repo ? choice : '');
      modal.resolve(onProjectBranch ? candidate : manualPath);
      modal.hide();
    };

    const handleCancel = () => {
      modal.resolve(null);
      modal.hide();
    };

    const handleOpenChange = (open: boolean) => {
      if (!open) {
        handleCancel();
      }
    };

    return (
      <div className="fixed inset-0 z-[10000] pointer-events-none [&>*]:pointer-events-auto">
        <Dialog open={modal.visible} onOpenChange={handleOpenChange}>
          <DialogContent className="w-full h-[min(640px,calc(100dvh-82px))] flex flex-col">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>

            <div className="flex-1 flex flex-col space-y-4 overflow-y-auto">
              {/* Legend */}
              <div className="text-xs text-muted-foreground border-b pb-2">
                {t('folderPicker.legend')}
              </div>

              {/* Manual path input */}
              <div className="space-y-2">
                <div className="text-sm font-medium">
                  {t('folderPicker.manualPathLabel')}
                </div>
                <div className="flex space-x-2 min-w-0">
                  <Input
                    value={manualPath}
                    onChange={handleManualPathChange}
                    placeholder="/path/to/your/project"
                    className="flex-1 min-w-0"
                  />
                  <Button
                    onClick={handleManualPathSubmit}
                    variant="outline"
                    size="sm"
                    className="flex-shrink-0"
                  >
                    {t('folderPicker.go')}
                  </Button>
                </div>
              </div>

              {/* Search input */}
              <div className="space-y-2">
                <div className="text-sm font-medium">
                  {t('folderPicker.searchLabel')}
                </div>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={t('common:ui.filterFoldersAndFiles')}
                    className="pl-10"
                  />
                </div>
              </div>

              {/* Navigation */}
              <div className="flex items-center space-x-2 min-w-0">
                <Button
                  onClick={handleHomeDirectory}
                  aria-label={t('folderPicker.home')}
                  variant="outline"
                  size="sm"
                  className="flex-shrink-0"
                >
                  <Home className="h-4 w-4" />
                </Button>
                <Button
                  onClick={handleParentDirectory}
                  aria-label={t('folderPicker.parentDirectory')}
                  variant="outline"
                  size="sm"
                  disabled={!currentPath || currentPath === '/'}
                  className="flex-shrink-0"
                >
                  <ChevronUp className="h-4 w-4" />
                </Button>
                <div className="text-sm text-muted-foreground flex-1 truncate min-w-0">
                  {currentPath || t('folderPicker.home')}
                </div>
                <Button
                  onClick={handleSelectCurrent}
                  variant="outline"
                  size="sm"
                  disabled={
                    !currentPath ||
                    (inspectProject &&
                      (pending || currentPath !== candidate || !info?.exists))
                  }
                  className="flex-shrink-0"
                >
                  {t('folderPicker.selectCurrent')}
                </Button>
              </div>

              {inspectProject &&
                candidate &&
                (pending ? (
                  <p role="status" className="text-xs text-low">
                    {t('branchPicker.checking')}
                  </p>
                ) : preview?.error || !info?.exists ? (
                  <p role="alert" className="break-all text-xs text-error">
                    {preview?.error ||
                      t('cardRepos.missingPath', { path: candidate })}
                  </p>
                ) : info.is_git_repo && preview?.options ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-normal">
                    <span>
                      {info.existing_repo
                        ? t('branchPicker.project')
                        : t('branchPicker.newDefault')}
                    </span>
                    <TargetBranchPicker
                      key={candidate}
                      path={info.path}
                      name={info.name}
                      options={preview.options}
                      value={
                        info.existing_repo
                          ? choice
                          : choice || folderDefault(info)
                      }
                      fallback={folderDefault(info)}
                      resetLabel={
                        info.existing_repo
                          ? t('branchPicker.inherit')
                          : undefined
                      }
                      onChange={(branch) =>
                        setPreview((prev) =>
                          prev?.path === candidate
                            ? { ...prev, choice: branch }
                            : prev
                        )
                      }
                      onOptions={(options) =>
                        setPreview((prev) =>
                          prev?.path === candidate ? { ...prev, options } : prev
                        )
                      }
                    />
                    {info.existing_repo && (
                      <span className={choice ? 'text-brand' : 'text-low'}>
                        {choice
                          ? t('branchPicker.overridden')
                          : t('branchPicker.inherited')}
                      </span>
                    )}
                  </div>
                ) : null)}
              {/* Directory listing */}
              <div className="min-h-24 flex-1 border rounded-md overflow-auto">
                {loading ? (
                  <div className="p-4 text-center text-muted-foreground">
                    Loading...
                  </div>
                ) : error ? (
                  <Alert variant="destructive" className="m-4">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                ) : filteredEntries.length === 0 ? (
                  <div className="p-4 text-center text-muted-foreground">
                    {searchTerm.trim()
                      ? 'No matches found'
                      : 'No folders found'}
                  </div>
                ) : (
                  <div className="p-2">
                    {filteredEntries.map((entry, index) => (
                      <div
                        key={index}
                        className={`flex items-center space-x-2 p-2 rounded cursor-pointer hover:bg-accent ${
                          !entry.is_directory
                            ? 'opacity-50 cursor-not-allowed'
                            : ''
                        }`}
                        onClick={() =>
                          entry.is_directory && handleFolderClick(entry)
                        }
                        title={entry.name} // Show full name on hover
                      >
                        {entry.is_directory ? (
                          entry.is_git_repo ? (
                            <FolderOpen className="h-4 w-4 text-success flex-shrink-0" />
                          ) : (
                            <Folder className="h-4 w-4 text-blue-600 flex-shrink-0" />
                          )
                        ) : (
                          <File className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        )}
                        <span className="text-sm flex-1 truncate min-w-0">
                          {entry.name}
                        </span>
                        {entry.is_git_repo && (
                          <span className="text-xs text-success bg-green-100 px-2 py-1 rounded flex-shrink-0">
                            {t('folderPicker.gitRepo')}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleCancel}>
                {t('buttons.cancel')}
              </Button>
              <Button
                onClick={handleSelectManual}
                disabled={
                  !manualPath.trim() ||
                  (inspectProject && (pending || !info?.exists))
                }
              >
                {t('folderPicker.selectPath')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }
);

export const FolderPickerDialog = defineModal<
  FolderPickerDialogProps,
  string | null
>(FolderPickerDialogImpl);
