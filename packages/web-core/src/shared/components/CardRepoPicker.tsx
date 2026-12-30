import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { repoApi } from '@/shared/lib/api';
import { StarIcon, WarningIcon } from '@phosphor-icons/react';
import { cn } from '@/shared/lib/utils';
import {
  repoError,
  useProjectRepoDetails,
} from '@/shared/hooks/useProjectRepoDetails';
import { cardSelection, type CardRepo } from '@/shared/lib/cardRepos';
import { DIRECT_FOLDER_BRANCH } from '@/shared/lib/directFolder';
import { repoBadge } from './RepoRow';

export function CardRepoPicker({
  projectId,
  value,
  onChange,
  disabled,
  onRun,
}: {
  projectId: string;
  value: CardRepo[] | null;
  onChange: (next: CardRepo[]) => void;
  disabled?: boolean;
  /** Shows the run summary and button (card detail). */
  onRun?: () => void;
}) {
  const { t } = useTranslation('common');
  const { data: repos, isError } = useProjectRepoDetails(projectId);
  // Names for repos removed from the project but still registered.
  const { data: registered } = useQuery({
    queryKey: ['repos', 'list'],
    queryFn: () => repoApi.list(),
    enabled: Boolean(
      repos && value?.some((v) => !repos.some((r) => r.repo.id === v.repo_id))
    ),
  });
  if (isError) {
    return (
      <p role="alert" className="text-xs text-error">
        {t('cardRepos.loadFailed')}
      </p>
    );
  }
  if (!repos) return null;

  const linkedIds = repos.map((r) => r.repo.id);
  const selection = cardSelection(value, linkedIds);
  const chosen = (id: string) => selection.find((r) => r.repo_id === id);
  const removed = selection.filter((r) => !linkedIds.includes(r.repo_id));
  const broken = repos.some((r) => {
    const pick = chosen(r.repo.id);
    return pick && repoError(r, pick.target_branch || r.branch);
  });
  const single = repos.length === 1 && removed.length === 0 && !broken;

  const nameOf = (id: string) => {
    const linked = repos.find((r) => r.repo.id === id);
    const known = registered?.find((r) => r.id === id);
    return (
      linked?.name ?? (known?.display_name || known?.name) ?? id.slice(0, 8)
    );
  };
  const direct = selection.some((s) => {
    const r = repos.find((d) => d.repo.id === s.repo_id);
    return r && (s.target_branch || r.branch) === DIRECT_FOLDER_BRANCH;
  });
  const directNote = direct && (
    <p className="rounded-sm border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-300">
      {t('cardRepos.directSerial')}
    </p>
  );
  const run = onRun && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="min-w-0 text-xs text-low" aria-live="polite">
        {selection.length > 0
          ? t('cardRepos.summary', {
              count: selection.length,
              repos: selection.map((s) => nameOf(s.repo_id)).join(', '),
            })
          : t('cardRepos.cannotRun')}
      </p>
      <button
        type="button"
        onClick={onRun}
        disabled={
          disabled || selection.length === 0 || removed.length > 0 || broken
        }
        className="ml-auto rounded-sm bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50"
      >
        {t('cardRepos.run', { count: selection.length })}
      </button>
    </div>
  );

  if (repos.length === 0 && removed.length === 0) {
    return (
      <div className="space-y-2">
        <p className="rounded-sm border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
          <strong>{t('cardRepos.noRepos')}</strong> {t('cardRepos.noReposHint')}
        </p>
        {run}
      </div>
    );
  }
  if (single && selection.length === 1) {
    const only = repos[0];
    const branch = selection[0].target_branch || only.branch;
    return (
      <div className="space-y-2">
        <p className="rounded-sm border border-border px-3 py-2 text-xs text-low">
          {t('cardRepos.title')}:{' '}
          <span className="font-medium text-high">{only.name}</span> ·{' '}
          {branch === DIRECT_FOLDER_BRANCH ? t('cardRepos.direct') : branch}
        </p>
        {directNote}
        {run}
      </div>
    );
  }

  const toggle = (id: string, on: boolean) =>
    onChange(
      on
        ? [...selection, { repo_id: id, target_branch: '' }]
        : selection.filter((r) => r.repo_id !== id)
    );

  const picker = (
    <fieldset
      disabled={disabled}
      className="min-w-0 rounded-sm border border-border"
    >
      <legend className="sr-only">{t('cardRepos.title')}</legend>
      <div className="flex justify-between gap-2 border-b border-border px-3 py-2 text-xs">
        <span aria-hidden className="font-semibold text-high">
          {t('cardRepos.title')}
        </span>
        <span className="text-low">
          {t('cardRepos.selected', {
            selected: selection.length,
            total: repos.length + removed.length,
          })}
        </span>
      </div>
      <ul className="divide-y divide-border/60">
        {repos.map((r, index) => {
          const pick = chosen(r.repo.id);
          const branch = pick?.target_branch || r.branch;
          const error = pick ? repoError(r, branch) : null;
          const options = [...new Set([branch, ...r.branches])];
          return (
            <li key={r.repo.id} className="px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-[12rem] flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-brand"
                    checked={Boolean(pick)}
                    onChange={(e) => toggle(r.repo.id, e.target.checked)}
                  />
                  <span className="truncate text-sm font-medium text-high">
                    {r.name}
                  </span>
                  {index === 0 && repos.length > 1 && (
                    <span className={repoBadge.primary}>
                      <StarIcon weight="fill" className="size-2.5" />
                      {t('cardRepos.primary')}
                    </span>
                  )}
                  <span
                    className={
                      r.missing
                        ? repoBadge.error
                        : r.isGit
                          ? repoBadge.git
                          : repoBadge.direct
                    }
                  >
                    {r.missing
                      ? t('cardRepos.missingFolder')
                      : r.isGit && r.branch !== DIRECT_FOLDER_BRANCH
                        ? r.branch
                        : t('cardRepos.direct')}
                  </span>
                </label>
                {pick && r.isGit && branch !== DIRECT_FOLDER_BRANCH && (
                  <select
                    aria-label={t('cardRepos.branchFor', { repo: r.name })}
                    className={cn(
                      'max-w-[11rem] rounded-sm border border-border bg-secondary px-2 py-1 font-mono text-xs text-high',
                      error && 'border-error text-error'
                    )}
                    value={branch}
                    onChange={(e) =>
                      onChange(
                        selection.map((s) =>
                          s.repo_id === r.repo.id
                            ? {
                                ...s,
                                target_branch:
                                  e.target.value === r.branch
                                    ? ''
                                    : e.target.value,
                              }
                            : s
                        )
                      )
                    }
                  >
                    {options.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {error && (
                <p role="alert" className="mt-1 text-xs text-error">
                  {error === 'missing_path'
                    ? t('cardRepos.missingPath', { path: r.repo.path })
                    : t('cardRepos.missingBranch', { branch })}
                </p>
              )}
            </li>
          );
        })}
        {removed.map((r) => (
          <li key={r.repo_id} className="px-3 py-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-error">
              <input
                type="checkbox"
                className="h-4 w-4 accent-brand"
                checked
                onChange={() => toggle(r.repo_id, false)}
              />
              <WarningIcon className="size-3.5 shrink-0" />
              {t('cardRepos.removed', { id: nameOf(r.repo_id) })}
            </label>
          </li>
        ))}
      </ul>
      {(selection.length === 0 || removed.length > 0 || broken) && (
        <p
          role="alert"
          className="border-t border-border px-3 py-2 text-xs text-error"
        >
          {selection.length === 0
            ? t('cardRepos.none')
            : t('cardRepos.blocked')}
        </p>
      )}
    </fieldset>
  );

  return (
    <div className="space-y-2">
      {picker}
      {directNote}
      {run}
    </div>
  );
}
