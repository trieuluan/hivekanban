import type { SettingsView } from './PluginSettings';
import type {
  ConflictPolicy,
  DependencyStatus,
  PluginDependency,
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

export type InstallPlan = {
  commands: string[];
  manual: string[];
  platform: string;
};
export type InstallInput = {
  roles?: string[];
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
  roles: input.roles ?? null,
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

export type UpdateInfo = {
  notes?: string | null;
  label: string;
  hash: string;
  tag: string | null;
  commit: string | null;
};
export type ModelRow = {
  spec: {
    id: string;
    label: string;
    version: string;
    when: Record<string, string>;
  };
  current: null | { version: string; bytes: number };
  users: string[];
  ready: boolean;
  reusable: boolean;
  stage?: string;
  owner?: string;
};
export const pluginsApi = {
  updateInfo: (name: string) =>
    call<UpdateInfo | null>(`/${seg(name)}/update-info`),
  models: (name: string) => call<ModelRow[]>(`/${seg(name)}/models`),
  modelAction: (name: string, id: string, action: string) =>
    call<boolean>(
      `/${seg(name)}/models/${seg(id)}/${seg(action)}`,
      json('POST')
    ),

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
    call<{
      options?: { id: string; label: string }[];
      audio?: string;
      image?: string;
      video?: string;
    }>(`/${seg(name)}/settings/${seg(action)}`, json('POST', { values, text })),
  plan: (dependencies: PluginDependency[]) =>
    call<InstallPlan>('/dependencies/plan', json('POST', { dependencies })),
  async installSystem(
    dependencies: PluginDependency[],
    confirm: string[],
    signal: AbortSignal,
    progress: (s: string) => void
  ) {
    const res = await fetch('/api/plugins/dependencies/install', {
      ...json('POST', { dependencies, confirm }),
      signal,
    });
    if (!res.ok) {
      await handleApiResponse(res);
      throw Error(res.statusText);
    }
    const reader = res.body?.getReader();
    if (!reader) throw Error('Empty response');
    const decoder = new TextDecoder();
    let log = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      log += decoder.decode(value, { stream: true });
      progress(log);
    }
    if (log.trim().split('\n').at(-1) !== 'DONE')
      throw Error(log.trim().split('\n').at(-1) || 'Disconnected');
  },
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
  upgrade: (
    name: string,
    req: Partial<UpgradePluginRequest> & { expected_hash?: string }
  ) =>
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
