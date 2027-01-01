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
import { TargetBranchPicker } from './TargetBranchPicker';
import type { BranchOptions } from '@/shared/hooks/useProjectRepoDetails';

const pill =
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold';
export const repoBadge = {
  git: `${pill} border-emerald-500/35 bg-emerald-500/15 text-emerald-300`,
  direct: `${pill} border-sky-500/35 bg-sky-500/15 text-sky-300`,
  primary: `${pill} border-brand/50 bg-brand/15 text-brand`,
  error: `${pill} border-error/50 bg-error/10 text-error`,
};

export interface RepoRowData extends BranchOptions {
  name: string;
  path: string;
  isGit: boolean;
  branch: string;
  inheritedBranch?: string;
  override?: string;
  missing: boolean;
}

export function RepoRow({
  row,
  primary,
  disabled,
  onBranch,
  onOptions,
  canFetch,
  onPrimary,
  onRemove,
  onInitGit,
}: {
  row: RepoRowData;
  /** `undefined` = only one repo: no primary controls. */
  primary?: boolean;
  disabled?: boolean;
  onBranch: (branch: string) => void;
  onOptions?: (options: BranchOptions) => void;
  canFetch?: boolean;
  onPrimary: () => void;
  onRemove: () => void;
  onInitGit?: () => void;
}) {
  const { t } = useTranslation('common');
  const error = repoError(row, row.branch);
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
                    row?.querySelector<HTMLElement>('[data-branch-picker]') ??
                    row?.querySelector('button')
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
                  near?.querySelector<HTMLElement>('[data-branch-picker]') ??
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
        <div className="mt-2 flex flex-wrap items-center gap-2 pl-10 text-xs text-low">
          {t('cardRepos.targetBranch')}
          <TargetBranchPicker
            path={row.path}
            name={row.name}
            value={row.inheritedBranch ? (row.override ?? '') : row.branch}
            resetLabel={
              row.inheritedBranch ? t('branchPicker.inherit') : undefined
            }
            fallback={row.inheritedBranch}
            options={row}
            allowDirect
            invalid={!!error}
            disabled={disabled}
            onChange={onBranch}
            onOptions={onOptions}
            canFetch={canFetch}
          />
          {row.inheritedBranch && (
            <span className={row.override ? repoBadge.primary : 'text-low'}>
              {row.override
                ? t('branchPicker.overridden')
                : t('branchPicker.inherited')}
            </span>
          )}
        </div>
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
