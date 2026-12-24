import { useEffect, useMemo, useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useExecutionProcessesContext } from '@/shared/hooks/useExecutionProcessesContext';
import { useLogsPanel } from '@/shared/hooks/useLogsPanel';
import { useWorkspaceContext } from '@/shared/hooks/useWorkspaceContext';
import { useTerminal } from '@/shared/hooks/useTerminal';
import { executionProcessesApi } from '@/shared/lib/api';
import { formatProcessDisplayInfo } from '@/shared/lib/processDisplayLabel';
import { useDismissedProcessesStore } from '@/shared/stores/useDismissedProcessesStore';
import { ProcessListItem } from '@vibe/ui/components/ProcessListItem';
import { InputField } from '@vibe/ui/components/InputField';
import {
  CaretUpIcon,
  CaretDownIcon,
  CaretRightIcon,
  TerminalIcon,
  XIcon,
} from '@phosphor-icons/react';
import { cn } from '@/shared/lib/utils';

const EMPTY_DISMISSED_IDS: string[] = [];

export function ProcessListContainer() {
  const {
    logsPanelContent,
    logSearchQuery: searchQuery,
    logMatchIndices,
    logCurrentMatchIdx: currentMatchIdx,
    setLogSearchQuery: onSearchQueryChange,
    handleLogPrevMatch: onPrevMatch,
    handleLogNextMatch: onNextMatch,
    viewProcessInPanel: onSelectProcess,
    expandTerminal,
    collapseTerminal,
    isTerminalExpanded,
    isTerminalAutoOpenSuppressed,
  } = useLogsPanel();

  const selectedProcessId =
    logsPanelContent?.type === 'process' ? logsPanelContent.processId : null;
  const disableAutoSelect =
    logsPanelContent?.type === 'tool' || logsPanelContent?.type === 'terminal';
  const matchCount = logMatchIndices.length;
  const { t } = useTranslation('common');
  const { workspace } = useWorkspaceContext();
  const workspaceId = workspace?.id ?? '';
  const { getTabsForWorkspace, createTab, clearWorkspaceTabs } = useTerminal();
  const terminalTabs = workspaceId ? getTabsForWorkspace(workspaceId) : [];
  const { executionProcessesVisible } = useExecutionProcessesContext();
  const selected = executionProcessesVisible.find(
    (p) => p.id === selectedProcessId && p.run_reason === 'codingagent'
  );
  const { data: details } = useQuery({
    queryKey: ['processDetails', selected?.id, selected?.status],
    queryFn: () => executionProcessesApi.getDetails(selected!.id),
    enabled: !!selected,
    refetchInterval: selected?.status === 'running' ? 15000 : false,
  });
  const action = selected?.executor_action.typ;
  const phase =
    action?.type === 'ReviewRequest'
      ? 'review'
      : action && 'executor_config' in action
        ? action.executor_config.crew_phase
        : null;
  const [showAgentHistory, setShowAgentHistory] = useState(false);

  const dismissedIds = useDismissedProcessesStore(
    (s) =>
      (workspaceId ? s.dismissedByWorkspace[workspaceId] : undefined) ??
      EMPTY_DISMISSED_IDS
  );
  const dismissProcess = useDismissedProcessesStore((s) => s.dismissProcess);
  const dismissProcesses = useDismissedProcessesStore(
    (s) => s.dismissProcesses
  );
  const dismissedSet = useMemo(() => new Set(dismissedIds), [dismissedIds]);

  // Sort processes by created_at descending (newest first), excluding dismissed stopped items
  const sortedProcesses = useMemo(() => {
    return executionProcessesVisible
      .filter((proc) => proc.status === 'running' || !dismissedSet.has(proc.id))
      .sort((a, b) => {
        return (
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
      });
  }, [dismissedSet, executionProcessesVisible]);

  // Separate primary interactive/server processes from completed historical Agent CLI JSON logs
  const { primaryProcesses, archivedAgentProcesses } = useMemo(() => {
    const primary: typeof sortedProcesses = [];
    const archived: typeof sortedProcesses = [];
    for (const proc of sortedProcesses) {
      if (proc.run_reason !== 'codingagent' || proc.status === 'running') {
        primary.push(proc);
      } else {
        archived.push(proc);
      }
    }
    return { primaryProcesses: primary, archivedAgentProcesses: archived };
  }, [sortedProcesses]);

  const stoppedPrimaryIds = useMemo(
    () =>
      primaryProcesses.filter((p) => p.status !== 'running').map((p) => p.id),
    [primaryProcesses]
  );

  // Keep archived agent list open if user explicitly selected an old agent process
  useEffect(() => {
    if (
      selectedProcessId &&
      archivedAgentProcesses.some((p) => p.id === selectedProcessId)
    ) {
      setShowAgentHistory(true);
    }
  }, [archivedAgentProcesses, selectedProcessId]);

  // Auto-select running/latest App Server or Script process; otherwise open Terminal
  // unless the user explicitly closed/collapsed it in this workspace.
  useEffect(() => {
    if (disableAutoSelect || selectedProcessId) return;
    if (primaryProcesses.length > 0) {
      onSelectProcess(primaryProcesses[0].id);
    } else if (!isTerminalAutoOpenSuppressed) {
      expandTerminal();
    }
  }, [
    disableAutoSelect,
    expandTerminal,
    isTerminalAutoOpenSuppressed,
    onSelectProcess,
    primaryProcesses,
    selectedProcessId,
  ]);

  const handleSelectProcess = useCallback(
    (processId: string) => {
      onSelectProcess(processId);
    },
    [onSelectProcess]
  );

  const handleOpenTerminal = useCallback(() => {
    if (workspace?.id && workspace.container_ref && terminalTabs.length === 0) {
      createTab(workspace.id, workspace.container_ref);
    }
    expandTerminal();
  }, [createTab, expandTerminal, terminalTabs.length, workspace]);

  const handleCloseAllTerminals = useCallback(() => {
    if (workspaceId) {
      clearWorkspaceTabs(workspaceId);
    }
    collapseTerminal();
  }, [clearWorkspaceTabs, collapseTerminal, workspaceId]);

  const handleDismissProcess = useCallback(
    (processId: string) => {
      if (!workspaceId) return;
      dismissProcess(workspaceId, processId);
      if (selectedProcessId === processId) {
        const next = primaryProcesses.find((p) => p.id !== processId);
        if (next) {
          onSelectProcess(next.id);
        } else {
          collapseTerminal();
        }
      }
    },
    [
      collapseTerminal,
      dismissProcess,
      onSelectProcess,
      primaryProcesses,
      selectedProcessId,
      workspaceId,
    ]
  );

  const handleClearStoppedPrimary = useCallback(() => {
    if (!workspaceId || stoppedPrimaryIds.length === 0) return;
    dismissProcesses(workspaceId, stoppedPrimaryIds);
    if (selectedProcessId && stoppedPrimaryIds.includes(selectedProcessId)) {
      const nextRunning = primaryProcesses.find(
        (p) => !stoppedPrimaryIds.includes(p.id)
      );
      if (nextRunning) {
        onSelectProcess(nextRunning.id);
      } else {
        collapseTerminal();
      }
    }
  }, [
    collapseTerminal,
    dismissProcesses,
    onSelectProcess,
    primaryProcesses,
    selectedProcessId,
    stoppedPrimaryIds,
    workspaceId,
  ]);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter') {
        if (e.shiftKey) {
          onPrevMatch?.();
        } else {
          onNextMatch?.();
        }
      } else if (e.key === 'Escape') {
        onSearchQueryChange?.('');
      }
    },
    [onPrevMatch, onNextMatch, onSearchQueryChange]
  );

  const showSearch = onSearchQueryChange !== undefined;

  const searchBar = showSearch && (
    <div
      className="flex items-center gap-2 shrink-0 mx-base mb-base"
      onKeyDown={handleSearchKeyDown}
    >
      <InputField
        value={searchQuery}
        onChange={onSearchQueryChange}
        placeholder={t('logs.searchLogs')}
        variant="search"
        className="flex-1"
      />
      {searchQuery && (
        <>
          <span className="text-xs text-low whitespace-nowrap">
            {matchCount > 0
              ? t('search.matchCount', {
                  current: currentMatchIdx + 1,
                  total: matchCount,
                })
              : t('search.noMatches')}
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={onPrevMatch}
              disabled={matchCount === 0}
              className="p-1 text-low hover:text-normal disabled:opacity-50 disabled:cursor-not-allowed"
              title={t('common:ui.previousMatchShiftEnter')}
            >
              <CaretUpIcon className="size-icon-sm" weight="bold" />
            </button>
            <button
              onClick={onNextMatch}
              disabled={matchCount === 0}
              className="p-1 text-low hover:text-normal disabled:opacity-50 disabled:cursor-not-allowed"
              title={t('common:ui.nextMatchEnter')}
            >
              <CaretDownIcon className="size-icon-sm" weight="bold" />
            </button>
          </div>
        </>
      )}
    </div>
  );

  const terminalItem = (
    <div
      role="button"
      tabIndex={0}
      onClick={handleOpenTerminal}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpenTerminal();
        }
      }}
      className={cn(
        'group w-full h-[28px] flex items-center gap-half px-half rounded-sm text-left transition-colors mb-1 cursor-pointer',
        isTerminalExpanded
          ? 'bg-primary border border-border text-high'
          : 'hover:bg-primary/50 text-normal'
      )}
    >
      <TerminalIcon
        className="size-icon-sm flex-shrink-0 text-low"
        weight="regular"
      />
      <span
        className={cn(
          'text-sm truncate flex-1 font-medium',
          isTerminalExpanded ? 'text-high' : 'text-normal'
        )}
      >
        {t('processes.terminal')}
      </span>
      {terminalTabs.length > 0 && (
        <span className="inline-flex items-center gap-1 shrink-0">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-400 group-hover:hidden"
            title={`${terminalTabs.length} phiên Terminal đang chạy`}
          >
            <span className="size-1.5 rounded-full bg-emerald-400" />
            {terminalTabs.length}
          </span>
          <button
            type="button"
            title="Đóng và dừng tất cả Terminal"
            aria-label="Đóng và dừng tất cả Terminal"
            onClick={(e) => {
              e.stopPropagation();
              handleCloseAllTerminals();
            }}
            className="hidden group-hover:inline-flex items-center justify-center rounded p-0.5 text-low hover:bg-secondary hover:text-high"
          >
            <XIcon className="size-3.5" weight="bold" />
          </button>
        </span>
      )}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 w-full bg-secondary">
      <div className="flex-1 overflow-y-auto pt-half px-base pb-2 space-y-1">
        {terminalItem}
        {selected && (phase || !!details?.observed_models?.length) && (
          <div className="break-words px-half text-xs text-low">
            {[
              phase && t('settings:settings.captain.' + phase),
              ...(details?.observed_models ?? []),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        )}

        {stoppedPrimaryIds.length > 0 && (
          <div className="flex items-center justify-between px-half pt-1 pb-0.5 text-[11px] text-low">
            <span className="font-medium">Tiến trình</span>
            <button
              type="button"
              onClick={handleClearStoppedPrimary}
              className="rounded px-1.5 py-0.5 text-[11px] text-low transition-colors hover:bg-primary hover:text-normal"
              title="Ẩn toàn bộ tiến trình đã dừng khỏi danh sách"
            >
              Dọn đã dừng ({stoppedPrimaryIds.length})
            </button>
          </div>
        )}

        <div className="space-y-0.5">
          {primaryProcesses.map((process) => {
            const info = formatProcessDisplayInfo(process);
            return (
              <ProcessListItem
                key={process.id}
                runReason={process.run_reason}
                status={process.status}
                startedAt={process.started_at}
                labelOverride={info.title || undefined}
                subtitle={info.subtitle}
                selected={process.id === selectedProcessId}
                onClick={() => handleSelectProcess(process.id)}
                onStop={
                  process.status === 'running' &&
                  process.run_reason !== 'codingagent'
                    ? () =>
                        void executionProcessesApi.stopExecutionProcess(
                          process.id
                        )
                    : undefined
                }
                onDismiss={
                  process.status !== 'running'
                    ? () => handleDismissProcess(process.id)
                    : undefined
                }
              />
            );
          })}
          {primaryProcesses.length === 0 && (
            <p className="px-half py-1 text-[11px] text-low">
              Chưa có Dev Server / Script nào chạy
            </p>
          )}
        </div>

        {archivedAgentProcesses.length > 0 && (
          <div className="pt-2 mt-2 border-t border-border/70">
            <button
              type="button"
              onClick={() => setShowAgentHistory((v) => !v)}
              className="w-full flex items-center gap-1.5 px-half py-1 text-[11px] font-medium text-low hover:text-normal transition-colors text-left"
            >
              <CaretRightIcon
                className={cn(
                  'size-3 shrink-0 transition-transform duration-150',
                  showAgentHistory && 'rotate-90'
                )}
                weight="bold"
              />
              <span className="truncate">
                Lịch sử Agent CLI ({archivedAgentProcesses.length})
              </span>
            </button>
            {showAgentHistory && (
              <div className="mt-1 space-y-0.5">
                {archivedAgentProcesses.map((process) => {
                  const info = formatProcessDisplayInfo(process);
                  return (
                    <ProcessListItem
                      key={process.id}
                      runReason={process.run_reason}
                      status={process.status}
                      startedAt={process.started_at}
                      labelOverride={info.title || undefined}
                      subtitle={info.subtitle}
                      selected={process.id === selectedProcessId}
                      onClick={() => handleSelectProcess(process.id)}
                      onDismiss={() => handleDismissProcess(process.id)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
      <div>{searchBar}</div>
    </div>
  );
}
