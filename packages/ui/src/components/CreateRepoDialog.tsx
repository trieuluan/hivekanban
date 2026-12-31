import { useState, useCallback, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './KeyboardDialog';
import { Button } from './Button';
import NiceModal, { useModal } from '@ebay/nice-modal-react';
import { FolderSimpleIcon, SpinnerIcon } from '@phosphor-icons/react';
import { defineModal } from '../lib/modals';

export interface CreateRepoDialogProps {
  onBrowseForPath?: (currentPath: string) => Promise<string | null | undefined>;
  onCreateRepo: (params: {
    parentPath: string;
    folderName: string;
    initGit: boolean;
  }) => Promise<void>;
  /** Offer creating a plain folder without `git init`. */
  allowPlainFolder?: boolean;
}

export type CreateRepoDialogResult = {
  action: 'created' | 'canceled';
};

const CreateRepoDialogImpl = NiceModal.create<CreateRepoDialogProps>(
  ({ onBrowseForPath, onCreateRepo, allowPlainFolder }) => {
    const { t } = useTranslation(['tasks', 'common']);
    const modal = useModal();

    const [name, setName] = useState('');
    const [initGit, setInitGit] = useState(true);
    const [parentPath, setParentPath] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const submitting = useRef(false);
    const nameId = useId();
    const locationId = useId();
    const [error, setError] = useState<string | null>(null);

    const handleBrowseForPath = useCallback(async () => {
      if (!onBrowseForPath) return;
      const selectedPath = await onBrowseForPath(parentPath);

      if (selectedPath) {
        setParentPath(selectedPath);
      }
    }, [onBrowseForPath, parentPath]);

    const handleCreate = useCallback(async () => {
      if (submitting.current) return;
      const trimmedName = name.trim();
      if (!trimmedName) {
        setError(t('git.createRepo.errors.nameRequired'));
        return;
      }

      submitting.current = true;
      setIsSubmitting(true);
      setError(null);
      try {
        await onCreateRepo({
          parentPath: parentPath.trim() || '.',
          folderName: trimmedName,
          initGit,
        });
        modal.resolve({ action: 'created' } as CreateRepoDialogResult);
        modal.hide();
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t('git.createRepo.errors.createFailed')
        );
      } finally {
        submitting.current = false;
        setIsSubmitting(false);
      }
    }, [name, initGit, onCreateRepo, parentPath, modal, t]);

    const handleCancel = useCallback(() => {
      if (submitting.current) return;
      modal.resolve({ action: 'canceled' } as CreateRepoDialogResult);
      modal.hide();
    }, [modal]);

    const canSubmit = name.trim().length > 0;

    return (
      <Dialog
        open={modal.visible}
        onOpenChange={handleCancel}
        uncloseable={isSubmitting}
      >
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>{t('git.createRepo.dialog.title')}</DialogTitle>
            <DialogDescription>
              {t('git.createRepo.dialog.description')}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-4">
            {/* Name input */}
            <div className="flex flex-col gap-2">
              <label htmlFor={nameId} className="text-sm font-medium">
                {t('git.createRepo.form.nameLabel')}
              </label>
              <input
                id={nameId}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('git.createRepo.form.namePlaceholder')}
                disabled={isSubmitting}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            {/* Location input */}
            <div className="flex flex-col gap-2">
              <label htmlFor={locationId} className="text-sm font-medium">
                {t('git.createRepo.form.locationLabel')}
              </label>
              <div className="flex gap-2">
                <input
                  id={locationId}
                  type="text"
                  value={parentPath}
                  onChange={(e) => setParentPath(e.target.value)}
                  placeholder={t('git.createRepo.form.locationPlaceholder')}
                  disabled={isSubmitting}
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={t('git.createRepo.browseDialog.title')}
                  onClick={handleBrowseForPath}
                  disabled={isSubmitting || !onBrowseForPath}
                >
                  <FolderSimpleIcon className="h-4 w-4" weight="fill" />
                </Button>
              </div>
            </div>

            {allowPlainFolder && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={initGit}
                  onChange={(e) => setInitGit(e.target.checked)}
                  disabled={isSubmitting}
                  className="accent-brand"
                />
                {t('git.createRepo.form.initGitLabel')}
              </label>
            )}

            {/* Error */}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={handleCancel}
              disabled={isSubmitting}
            >
              {t('common:buttons.cancel')}
            </Button>
            <Button
              onClick={handleCreate}
              disabled={isSubmitting || !canSubmit}
            >
              {isSubmitting ? (
                <>
                  <SpinnerIcon className="h-4 w-4 animate-spin mr-2" />
                  {t('git.createRepo.states.creating')}
                </>
              ) : (
                t('git.createRepo.buttons.createRepository')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const CreateRepoDialog = defineModal<
  CreateRepoDialogProps,
  CreateRepoDialogResult
>(CreateRepoDialogImpl);
