import type { SettingsView } from './PluginSettings';
import type {
  ConflictPolicy,
  DependencyStatus,
  ExecutorCompatibility,
  PluginConflict,
  InstalledPlugin,
  InstallPluginRequest,
  McpInjectionMode,
  McpToolPolicy,
  PluginMcpEntry,
  PluginMcpOAuthStatus,
  PluginMcpToolInfo,
  PluginSecretStatus,
  PluginSkillContent,
  PluginSkillEntry,
  PluginView,
  SingleSkillEntry,
  StartPluginOAuthResponse,
  UpgradePluginRequest,
} from 'shared/types';
import { handleApiResponse } from '@/shared/lib/api';

export class PluginConflictError extends Error {
  constructor(public conflicts: PluginConflict[]) {
    super('plugin_conflict');
    this.name = 'PluginConflictError';
  }
}

const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`/api/plugins${path}`, init);
  if (response.status === 409) {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as {
      error_data?: { conflicts?: PluginConflict[] };
    } | null;
    const conflicts = body?.error_data?.conflicts;
    if (conflicts?.length) throw new PluginConflictError(conflicts);
  }
  return handleApiResponse<T>(response);
};

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const seg = encodeURIComponent;

export type InstallInput = {
  source: string;
  singleMcp?: PluginMcpEntry;
  singleSkill?: SingleSkillEntry;
  tag?: string;
  commit?: string;
  conflictPolicy?: ConflictPolicy;
  secrets?: InstallPluginRequest['secrets'];
};

const toRequest = (input: InstallInput): InstallPluginRequest => ({
  source: input.source.trim(),
  ...(input.singleMcp ? { single_mcp: input.singleMcp } : {}),
  ...(input.singleSkill ? { single_skill: input.singleSkill } : {}),
  version: null,
  commit: input.commit?.trim() || null,
  tag: input.tag?.trim() || null,
  roles: null,
  boards: null,
  skill_clis: null,
  conflict_policy: input.conflictPolicy ?? 'abort',
  secrets: input.secrets ?? {},
});

export type ScopePatch = {
  roles?: string[];
  boards?: string[];
  enabled?: boolean;
  injection_mode?: 'always' | 'on_demand';
  tool_policies?: Record<string, McpToolPolicy | undefined>;
  instructions?: string;
};

export const pluginsApi = {
  settings: (name: string) =>
    call<SettingsView | null>(`/${seg(name)}/settings`),
  saveSettings: (name: string, values: SettingsView['values']) =>
    call<SettingsView>(`/${seg(name)}/settings`, json('PUT', values)),
  settingsAction: (
    name: string,
    action: string,
    values: SettingsView['values'],
    text: string
  ) =>
    call<{ options?: { id: string; label: string }[]; audio?: string }>(
      `/${seg(name)}/settings/${seg(action)}`,
      json('POST', { values, text })
    ),
  dependencies: (plugin: InstalledPlugin) =>
    call<DependencyStatus[]>(
      '/dependencies',
      json('POST', { owner: plugin.name, dependencies: plugin.dependencies })
    ),
  list: () => call<PluginView[]>(''),
  compatibility: () => call<ExecutorCompatibility[]>('/compatibility'),
  preview: (input: InstallInput) =>
    call<InstalledPlugin>('/preview', json('POST', toRequest(input))),
  install: (input: InstallInput) =>
    call<PluginView>('/install', json('POST', toRequest(input))),
  upgrade: (name: string, req: Partial<UpgradePluginRequest>) =>
    call<PluginView>(
      `/${seg(name)}/upgrade`,
      json('POST', {
        source: null,
        version: null,
        commit: null,
        tag: null,
        conflict_policy: 'abort',
        ...req,
      })
    ),
  latestTag: (name: string) => call<string | null>(`/${seg(name)}/latest-tag`),
  remove: (name: string) => call<void>(`/${seg(name)}`, json('DELETE')),
  setEnabled: (name: string, enabled: boolean) =>
    call<PluginView>(
      `/${seg(name)}/${enabled ? 'enable' : 'disable'}`,
      json('POST')
    ),
  setInjectionMode: (name: string, injection_mode: McpInjectionMode) =>
    call<PluginView>(
      `/${seg(name)}/injection-mode`,
      json('PUT', { injection_mode })
    ),
  updateMcp: (name: string, mcp: string, patch: ScopePatch) =>
    call<PluginMcpEntry>(`/${seg(name)}/mcp/${seg(mcp)}`, json('PUT', patch)),
  updateSkill: (name: string, skill: string, patch: ScopePatch) =>
    call<PluginSkillEntry>(
      `/${seg(name)}/skills/${seg(skill)}`,
      json('PUT', patch)
    ),
  getSkillContent: (name: string, skill: string) =>
    call<PluginSkillContent>(`/${seg(name)}/skills/${seg(skill)}/content`),
  setSecret: (name: string, mcp: string, secret: string, value: string) =>
    call<PluginSecretStatus>(
      `/${seg(name)}/mcp/${seg(mcp)}/secrets/${seg(secret)}`,
      json('PUT', { value })
    ),
  clearSecret: (name: string, mcp: string, secret: string) =>
    call<PluginSecretStatus>(
      `/${seg(name)}/mcp/${seg(mcp)}/secrets/${seg(secret)}`,
      json('DELETE')
    ),
  startOAuth: (name: string, mcp: string, redirectUri: string) =>
    call<StartPluginOAuthResponse>(
      `/${seg(name)}/mcp/${seg(mcp)}/oauth/start`,
      json('POST', { redirect_uri: redirectUri })
    ),
  disconnectOAuth: (name: string, mcp: string) =>
    call<PluginMcpOAuthStatus>(
      `/${seg(name)}/mcp/${seg(mcp)}/oauth`,
      json('DELETE')
    ),
  listMcpTools: (name: string, mcp: string) =>
    call<PluginMcpToolInfo[]>(`/${seg(name)}/mcp/${seg(mcp)}/tools`),
};
