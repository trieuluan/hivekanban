import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { GitBranchIcon, WarningIcon } from '@phosphor-icons/react';
import { projectsApi } from '@/shared/lib/api';
import {
  cardRepoProblem,
  cardSelection,
  readCardRepos,
} from '@/shared/lib/cardRepos';
import { isDirectFolderBranch } from '@/shared/lib/directFolder';
import { readTaskOrigin } from '@/shared/lib/taskOrigin';
import { repoBadge } from './RepoRow';

/** Which repos a board card will run on. React Query dedupes across cards. */
export function CardRepoChips({
  projectId,
  metadata,
}: {
  projectId: string;
  metadata: unknown;
}) {
  const { t } = useTranslation('common');
  const { data } = useQuery({
    queryKey: ['projects', projectId, 'repos', 'branches'],
    queryFn: () => projectsApi.listReposWithBranches(projectId),
    staleTime: 30_000,
  });
  if (!data) return null;
  const card = readCardRepos(metadata);
  const ids = data.repos.map((r) => r.id);
  const problem =
    cardRepoProblem(card, ids) ?? (ids.length === 0 ? 'empty' : null);
  const origin = readTaskOrigin(metadata)?.repoId;

  return (
    <span className="flex flex-wrap gap-1">
      {cardSelection(card, origin ? [origin] : ids).map((pick) => {
        const repo = data.repos.find((r) => r.id === pick.repo_id);
        if (!repo) return null;
        const branch = pick.target_branch || data.branches[repo.id];
        return (
          <span key={repo.id} className={repoBadge.primary}>
            <GitBranchIcon className="size-2.5" />
            {repo.display_name || repo.name}
            {isDirectFolderBranch(branch)
              ? ` (${t('cardRepos.direct')})`
              : branch && `:${branch}`}
          </span>
        );
      })}
      {problem && (
        <span className={repoBadge.error}>
          <WarningIcon className="size-2.5" />
          {problem === 'empty' ? t('cardRepos.noChosen') : t('cardRepos.fix')}
        </span>
      )}
    </span>
  );
}
