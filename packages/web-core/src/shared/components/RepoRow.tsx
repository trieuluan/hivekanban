import { useTranslation } from 'react-i18next';
import {
  FolderOpenIcon,
  GitBranchIcon,
  StarIcon,
  TrashIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { cn } from '@/shared/lib/utils';
import { repoError } from '@/shared/hooks/useProjectRepoDetails';
import { DIRECT_FOLDER_BRANCH } from '@/shared/lib/directFolder';

const pill =
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold';
export const repoBadge = {
  git: `${pill} border-emerald-500/35 bg-emerald-500/15 text-emerald-300`,
  direct: `${pill} border-sky-500/35 bg-sky-500/15 text-sky-300`,
  primary: `${pill} border-brand/50 bg-brand/15 text-brand`,
  error: `${pill} border-error/50 bg-error/10 text-error`,
};

export interface RepoRowData {
  name: string;
  path: string;
  isGit: boolean;
  branches: string[];
  branch: string;
  missing: boolean;
}

export function RepoRow({
  row,
  primary,
  disabled,
  onBranch,
  onPrimary,
  onRemove,
  onInitGit,
}: {
  row: RepoRowData;
  /** `undefined` = only one repo: no primary controls. */
  primary?: boolean;
  disabled?: boolean;
  onBranch: (branch: string) => void;
  onPrimary: () => void;
  onRemove: () => void;
  onInitGit?: () => void;
}) {
  const { t } = useTranslation('common');
  const error = repoError({ ...row, repo: undefined as never }, row.branch);
  const direct = !row.isGit;
  const Icon = error ? WarningIcon : direct ? FolderOpenIcon : GitBranchIcon;
  const button =
    'rounded-sm border border-border bg-secondary px-2 py-1 text-[11px] text-high hover:bg-secondary/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50';
  return (
    <li
      className={cn(
        'px-3 py-3',
        primary && 'bg-brand/5',
        error && 'bg-error/5'
      )}
    >
      <div className="flex flex-wrap items-start gap-2.5 sm:flex-nowrap">
        <span
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
            error ? repoBadge.error : direct ? repoBadge.direct : repoBadge.git
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-high">{row.name}</span>
            <span className={direct ? repoBadge.direct : repoBadge.git}>
              {direct ? t('cardRepos.directNoGit') : 'Git Worktree'}
            </span>
            {primary && (
              <span className={repoBadge.primary}>
                <StarIcon weight="fill" className="size-2.5" />
                {t('cardRepos.primaryRepo')}
              </span>
            )}
            {error && (
              <span className={repoBadge.error}>{t('cardRepos.fix')}</span>
            )}
          </div>
          <div className="break-all font-mono text-[11px] text-low">
            {row.path}
          </div>
        </div>
        <div className="flex w-full shrink-0 flex-wrap justify-end gap-1.5 sm:w-auto">
          {primary === false && (
            <button
              type="button"
              className={button}
              disabled={disabled}
              aria-label={t('cardRepos.makePrimaryFor', { repo: row.name })}
              onClick={(e) => {
                // This button goes away; keep focus on the same row.
                const row = e.currentTarget.closest('li');
                onPrimary();
                requestAnimationFrame(() =>
                  (
                    row?.querySelector('select') ?? row?.querySelector('button')
                  )?.focus()
                );
              }}
            >
              {t('cardRepos.makePrimary')}
            </button>
          )}
          {direct && !row.missing && onInitGit && (
            <button
              type="button"
              className={button}
              disabled={disabled}
              onClick={onInitGit}
            >
              {t('cardRepos.initGit')}
            </button>
          )}
          <button
            type="button"
            className={button}
            disabled={disabled}
            aria-label={t('cardRepos.remove', { repo: row.name })}
            onClick={(e) => {
              // The row goes away; move focus to a neighbour, not the page.
              const li = e.currentTarget.closest('li');
              const next = li?.nextElementSibling ?? li?.previousElementSibling;
              const dialog = li?.closest('[role="dialog"]');
              onRemove();
              requestAnimationFrame(() => {
                if (li?.isConnected) return;
                const near = next?.isConnected ? next : dialog;
                // Prefer the branch picker: Enter on a focused button acts.
                (
                  near?.querySelector('select') ??
                  near?.querySelector<HTMLElement>('input, button')
                )?.focus();
              });
            }}
          >
            <TrashIcon className="size-3.5" />
          </button>
        </div>
      </div>
      {row.isGit && !row.missing && (
        <label className="mt-2 flex flex-wrap items-center gap-2 pl-10 text-xs text-low">
          {t('cardRepos.targetBranch')}
          <select
            aria-label={t('cardRepos.branchFor', { repo: row.name })}
            className={cn(
              'rounded-sm border border-border bg-secondary px-2 py-1 font-mono text-xs text-high',
              error && 'border-error text-error'
            )}
            disabled={disabled}
            value={row.branch}
            onChange={(e) => onBranch(e.target.value)}
          >
            {[...new Set([row.branch, ...row.branches])]
              .filter((b) => b !== DIRECT_FOLDER_BRANCH)
              .map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            <option value={DIRECT_FOLDER_BRANCH}>
              {t('cardRepos.direct')}
            </option>
          </select>
        </label>
      )}
      {error && (
        <p
          role="alert"
          className="mt-2 rounded-sm border border-error/50 bg-error/10 px-3 py-2 text-xs text-error"
        >
          {error === 'missing_path'
            ? t('cardRepos.missingPath', { path: row.path })
            : t('cardRepos.missingBranch', { branch: row.branch })}
        </p>
      )}
    </li>
  );
}
