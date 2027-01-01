import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowClockwiseIcon,
  CaretDownIcon,
  CheckIcon,
  MagnifyingGlassIcon,
} from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { useTranslation } from 'react-i18next';
import {
  branchOptions,
  type BranchOptions,
  type RepoDetail,
} from '@/shared/hooks/useProjectRepoDetails';
import { repoApi } from '@/shared/lib/api';
import { DIRECT_FOLDER_BRANCH } from '@/shared/lib/directFolder';
import { cn } from '@/shared/lib/utils';

interface Props {
  path: string;
  name: string;
  value: string;
  options: BranchOptions;
  onChange: (branch: string) => void;
  onOptions?: (options: BranchOptions) => void;
  allowDirect?: boolean;
  /** Choosing this row clears the explicit branch. */
  resetLabel?: string;
  fallback?: string;
  current?: string;
  hostId?: string | null;
  fullWidth?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  canFetch?: boolean;
}

export function TargetBranchPicker({
  path,
  name,
  value,
  options,
  onChange,
  onOptions,
  allowDirect,
  resetLabel,
  fallback,
  current,
  hostId,
  fullWidth,
  disabled,
  invalid,
  canFetch = true,
}: Props) {
  const { t } = useTranslation('common');
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) (remote ? back.current : input.current)?.focus();
  }, [open, remote]);
  const direct = t('cardRepos.direct');
  const label = t('cardRepos.branchFor', { repo: name });
  const search = query.trim().toLowerCase();
  const matches = (branch: string) => branch.toLowerCase().includes(search);
  const locals = options.branches.filter(
    (b) => b !== DIRECT_FOLDER_BRANCH && matches(b)
  );
  const remotes = (options.remoteBranches ?? []).filter(matches);
  const groups = [
    {
      title: t('branchPicker.local'),
      items: locals.filter((b) => !b.startsWith('vk/')),
      remote: false,
    },
    {
      title: t('branchPicker.remote'),
      items: remotes.filter((b) => !b.includes('/vk/')),
      remote: true,
    },
    {
      title: t('branchPicker.agent'),
      items: locals.filter((b) => b.startsWith('vk/')),
      remote: false,
    },
    {
      title: t('branchPicker.agentRemote'),
      items: remotes.filter((b) => b.includes('/vk/')),
      remote: true,
    },
  ];

  function update(next: BranchOptions) {
    onOptions?.(next);
    // New-project rows live in dialog state. Linked rows are also validated
    // against React Query's local branch list before a card can run.
    if (hostId) return;
    client.setQueriesData<RepoDetail[]>(
      {
        queryKey: ['projects'],
        predicate: ({ queryKey: key }) =>
          key.length === 4 && key[2] === 'repos' && key[3] === 'details',
      },
      (rows) => rows?.map((r) => (r.repo.path === path ? { ...r, ...next } : r))
    );
  }

  function select(branch: string) {
    setOpen(false);
    onChange(branch);
  }

  async function run() {
    setBusy(true);
    setError('');
    try {
      if (remote) {
        const local = await repoApi.trackBranch(path, remote, hostId);
        update({
          branches: [...new Set([...options.branches, local])],
          remoteBranches: options.remoteBranches,
        });
        select(local);
      } else {
        update(branchOptions(await repoApi.fetchBranches(path, hostId)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const resolved = value || fallback;
  const display =
    resolved === DIRECT_FOLDER_BRANCH ? direct : resolved || resetLabel;
  const itemClass =
    'flex cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 font-mono text-xs text-high data-[selected=true]:bg-brand/15 data-[disabled=true]:opacity-50';
  return (
    <Popover.Root
      modal
      open={open}
      onOpenChange={(next) => {
        if (busy && remote) return;
        setOpen(next);
        setQuery('');
        setError('');
        setRemote('');
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          data-branch-picker
          aria-label={label}
          title={display}
          disabled={disabled}
          className={cn(
            'inline-flex min-w-24 max-w-full items-center justify-between gap-3 rounded-sm border border-border bg-secondary px-2 py-1 text-xs text-high hover:border-brand focus-visible:outline-brand disabled:opacity-50',
            fullWidth && 'w-full py-2',
            invalid && 'border-error text-error'
          )}
        >
          <span className="max-w-[min(16rem,48vw)] truncate font-mono">
            {display}
          </span>
          <CaretDownIcon className="size-3 shrink-0" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          align="start"
          sideOffset={5}
          collisionPadding={12}
          onKeyDown={(e) => e.stopPropagation()}
          className="z-[10001] flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[90vw] flex-col overflow-auto rounded-lg border border-border bg-panel text-xs text-normal shadow-xl"
        >
          {remote ? (
            <div className="space-y-3 p-3">
              <div className="break-all font-mono text-high">{remote}</div>
              <p>{t('branchPicker.confirm')}</p>
              <div className="flex justify-end gap-2">
                <button
                  ref={back}
                  type="button"
                  disabled={busy}
                  className="rounded-sm border border-border px-2 py-1"
                  onClick={() => {
                    setRemote('');
                    setError('');
                  }}
                >
                  {t('branchPicker.back')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="rounded-sm bg-brand px-2 py-1 font-semibold text-on-brand disabled:opacity-50"
                  onClick={run}
                >
                  {t('branchPicker.track')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <Command
                label={label}
                loop
                shouldFilter={false}
                className="flex min-h-24 flex-col"
              >
                <div className="flex items-center gap-2 border-b border-border px-3">
                  <MagnifyingGlassIcon className="size-4 shrink-0 text-low" />
                  <Command.Input
                    ref={input}
                    value={query}
                    onValueChange={setQuery}
                    placeholder={t('branchPicker.search')}
                    className="w-full bg-transparent py-2.5 text-high outline-none"
                  />
                </div>
                <Command.List className="max-h-64 overflow-y-auto overscroll-contain p-1">
                  <Command.Empty className="p-3 text-low">
                    {t('branchPicker.empty')}
                  </Command.Empty>
                  {resetLabel && matches(resetLabel) && (
                    <Command.Item
                      value="reset:"
                      className={itemClass}
                      disabled={busy}
                      onSelect={() => select('')}
                    >
                      <span className="font-sans">{resetLabel}</span>
                      {!value && (
                        <CheckIcon className="size-4 shrink-0 text-brand" />
                      )}
                    </Command.Item>
                  )}
                  {groups.map(
                    (group) =>
                      group.items.length > 0 && (
                        <Command.Group
                          key={group.title}
                          heading={group.title + ' · ' + group.items.length}
                          className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-low"
                        >
                          {group.items.map((branch) => (
                            <Command.Item
                              key={branch}
                              value={
                                (group.remote ? 'remote:' : 'local:') + branch
                              }
                              disabled={busy}
                              className={itemClass}
                              onSelect={() => {
                                setError('');
                                if (group.remote) setRemote(branch);
                                else select(branch);
                              }}
                            >
                              <span className="break-all">{branch}</span>
                              {!group.remote && current === branch && (
                                <span className="ml-auto text-low font-sans">
                                  {t('branchPicker.current')}
                                </span>
                              )}
                              {!group.remote && value === branch && (
                                <CheckIcon className="size-4 shrink-0 text-brand" />
                              )}
                            </Command.Item>
                          ))}
                        </Command.Group>
                      )
                  )}
                  {allowDirect && matches(direct) && (
                    <Command.Item
                      className={itemClass}
                      value={DIRECT_FOLDER_BRANCH}
                      disabled={busy}
                      onSelect={() => select(DIRECT_FOLDER_BRANCH)}
                    >
                      {direct}
                      {value === DIRECT_FOLDER_BRANCH && (
                        <CheckIcon className="size-4 text-brand" />
                      )}
                    </Command.Item>
                  )}
                </Command.List>
              </Command>
              {canFetch && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={run}
                  className="flex items-center gap-2 border-t border-border px-3 py-2 text-brand hover:bg-brand/10 disabled:opacity-60"
                >
                  <ArrowClockwiseIcon
                    className={cn('size-4', busy && 'animate-spin')}
                  />
                  {t('branchPicker.fetch')}
                </button>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="break-words px-3 pb-2 text-error">
              {error}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
