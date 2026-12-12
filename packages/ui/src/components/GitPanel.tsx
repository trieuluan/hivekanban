import type { ReactNode } from "react";
import { GitBranchIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn";
import { RepoCard, type RepoAction } from "./RepoCard";
import { InputField } from "./InputField";
import { ErrorAlert } from "./ErrorAlert";

export interface RepoInfo {
  id: string;
  name: string;
  targetBranch: string;
  commitsAhead: number;
  commitsBehind: number;
  remoteCommitsAhead?: number;
  prNumber?: number;
  prUrl?: string;
  prStatus?: "open" | "merged" | "closed" | "unknown";
  showPushButton?: boolean;
  isPushPending?: boolean;
  isPushSuccess?: boolean;
  isPushError?: boolean;
  isTargetRemote?: boolean;
  hasUncommittedChanges?: boolean;
  actionsLocked?: boolean;
}

interface GitPanelProps {
  repos: RepoInfo[];
  repoSelectedActions?: Record<string, RepoAction>;
  workingBranchName: string;
  onWorkingBranchNameChange: (name: string) => void;
  onActionsClick?: (repoId: string, action: RepoAction) => void;
  onRepoActionChange?: (repoId: string, action: RepoAction) => void;
  onPushClick?: (repoId: string) => void;
  onMoreClick?: (repoId: string) => void;
  onAddRepo?: () => void;
  approvalGate?: ReactNode;
  className?: string;
  error?: string | null;
}

export function GitPanel({
  repos,
  repoSelectedActions,
  workingBranchName,
  onWorkingBranchNameChange,
  onActionsClick,
  onRepoActionChange,
  onPushClick,
  onMoreClick,
  approvalGate,
  className,
  error,
}: GitPanelProps) {
  const { t } = useTranslation(["tasks", "common"]);

  return (
    <div
      className={cn(
        "flex flex-col flex-1 w-full bg-secondary text-low overflow-y-auto",
        className,
      )}
    >
      {error && <ErrorAlert message={error} />}
      {approvalGate && <div className="px-base pt-base">{approvalGate}</div>}
      <div className="px-base py-2">
        <div
          className="flex min-w-0 items-center gap-1.5"
          title={workingBranchName}
        >
          <GitBranchIcon className="size-icon-sm shrink-0" />
          <div
            className="min-w-0 flex-1"
            aria-label={t("common:sections.workingBranch")}
          >
            <InputField
              className="border-transparent bg-transparent px-1 hover:bg-panel focus-within:border-brand"
              variant="editable"
              value={workingBranchName}
              onChange={onWorkingBranchNameChange}
              placeholder={t("gitPanel.advanced.placeholder")}
            />
          </div>
        </div>
        {repos.map((repo, index) => (
          <details
            key={repo.id}
            open={index === 0}
            className="group border-b border-border last:border-0"
          >
            <summary
              className="cursor-pointer truncate py-2 font-medium text-high hover:text-brand"
              title={repo.name + " → " + repo.targetBranch}
            >
              {repo.name}{" "}
              <span className="font-normal text-low">
                → {repo.targetBranch}
              </span>
              {repo.commitsAhead > 0 && (
                <span className="ml-2 text-success">↑{repo.commitsAhead}</span>
              )}
              {repo.commitsBehind > 0 && (
                <span className="ml-2 text-error">↓{repo.commitsBehind}</span>
              )}
            </summary>
            <RepoCard
              compact
              repoId={repo.id}
              name={repo.name}
              targetBranch={repo.targetBranch}
              commitsAhead={repo.commitsAhead}
              commitsBehind={repo.commitsBehind}
              prNumber={repo.prNumber}
              prUrl={repo.prUrl}
              prStatus={repo.prStatus}
              showPushButton={repo.showPushButton}
              isPushPending={repo.isPushPending}
              isPushSuccess={repo.isPushSuccess}
              isPushError={repo.isPushError}
              isTargetRemote={repo.isTargetRemote}
              hasUncommittedChanges={repo.hasUncommittedChanges}
              actionsLocked={repo.actionsLocked}
              selectedAction={repoSelectedActions?.[repo.id] ?? "pull-request"}
              onSelectedActionChange={(action) =>
                onRepoActionChange?.(repo.id, action)
              }
              onChangeTarget={() => onActionsClick?.(repo.id, "change-target")}
              onRebase={() => onActionsClick?.(repo.id, "rebase")}
              onActionsClick={(action) => onActionsClick?.(repo.id, action)}
              onPushClick={() => onPushClick?.(repo.id)}
              onMoreClick={() => onMoreClick?.(repo.id)}
            />
          </details>
        ))}
      </div>
    </div>
  );
}
