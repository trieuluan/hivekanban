import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@vibe/ui/components/ConfirmDialog';
import { request } from './useOperations';

export interface McpGroup {
  workspace: string;
  project: string | null;
  name: string | null;
  branch: string;
  issue: string | null;
  supervised: boolean;
  launcher: number;
  child: number;
  started: number;
  kib: number;
  state: 'idle' | 'active' | 'unknown';
  protection: string | null;
  ticket?: string;
}
export function eligible(groups: McpGroup[]) {
  return groups.filter((g) => !g.supervised && g.state === 'idle' && g.ticket);
}
export function useMcpProcesses(
  enabled = true,
  refreshPreview?: () => Promise<unknown>
) {
  const { t } = useTranslation('common');
  const [step, setStep] = useState<'ready' | 'confirm' | 'stop'>('ready');
  const [message, setMessage] = useState('');
  const query = useQuery({
    queryKey: ['mcp-processes'],
    queryFn: ({ signal }) =>
      request<{ supported: boolean; groups: McpGroup[] }>('resources/mcp', {
        signal,
      }),
    enabled,
    refetchInterval: step === 'ready' ? 60000 : false,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  const busy = step !== 'ready' || query.isFetching;
  const stop = async (groups: McpGroup[]) => {
    const selected = eligible(groups);
    if (busy || query.isError || !selected.length) return;
    setStep('confirm');
    try {
      const targets = [...new Set(selected.map((g) => g.issue || g.branch))];
      const answer = await ConfirmDialog.show({
        variant: 'destructive',
        title: t('mcp.confirm', { count: selected.length }),
        message: t('mcp.message', {
          count: selected.length * 2,
          targets:
            targets.length <= 4
              ? targets.join(', ')
              : t('mcp.workspaces', { count: targets.length }),
        }),
        note: t('mcp.note'),
        confirmText: t('mcp.stop', { count: selected.length }),
        cancelText: t('cleanup.cancel'),
      });
      if (answer !== 'confirmed') return;
      setStep('stop');
      setMessage('');
      try {
        const result = await request<{ stopped: number; skipped: number }>(
          'resources/mcp/stop',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tickets: selected.map((g) => g.ticket) }),
          }
        );
        setMessage(t('mcp.result', result));
      } catch {
        setMessage(t('mcp.failed'));
      }
      await Promise.all([query.refetch(), refreshPreview?.()]);
    } finally {
      setStep('ready');
    }
  };
  return {
    groups: enabled && !query.isError ? (query.data?.groups ?? []) : [],
    busy,
    stop,
    step,
    message: step === 'stop' ? t('mcp.stopping') : message,
    query,
  };
}
