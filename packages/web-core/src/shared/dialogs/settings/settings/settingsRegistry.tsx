import { ComputerUseSection } from './ComputerUseSection';
import { DesktopExtensionsSection } from './DesktopExtensionsSection';
import {
  GearIcon,
  DesktopIcon,
  SquaresFourIcon,
  ChatTeardropTextIcon,
  AnchorIcon,
  GitBranchIcon,
  CpuIcon,
  CurrencyDollarIcon,
  TelegramLogoIcon,
  FlowArrowIcon,
  ClockCountdownIcon,
  PuzzlePieceIcon,
  PackageIcon,
} from '@phosphor-icons/react';
import type { Icon } from '@phosphor-icons/react';
import {
  CaptainSettingsSection,
  type CaptainSettingsTab,
} from './CaptainSettingsSection';
import { PricingSettingsSection } from './PricingSettingsSection';
import { ChatSettingsSection } from './ChatSettingsSection';
import { GeneralSettingsSection } from './GeneralSettingsSection';
import { PipelineSettingsSection } from './PipelineSettingsSection';
import { RecurrentSettingsSection } from './RecurrentSettingsSection';
import { ReposSettingsSection } from './ReposSettingsSection';
import { AgentsSettingsSection } from './AgentsSettingsSection';
import { PluginsSettingsSection } from './PluginsSettingsSection';
import { ExtensionsSettingsSection } from './ExtensionsSettingsSection';
import { TelegramSettingsSection } from './TelegramSettingsSection';

// ADR-018 — `organizations` and `remote-projects` sections are gone.
// Only host-scoped sections remain; the `universal` group is empty.
export type SettingsSectionType =
  | 'general'
  | 'chat'
  | 'captain'
  | 'pipeline'
  | 'recurrent'
  | 'repos'
  | 'agents'
  | 'pricing'
  | 'plugins'
  | 'computerUse'
  | 'desktopExtensions'
  | 'extensions'
  | 'telegram';

export type SettingsSectionGroup = 'host';

export type SettingsSectionInitialState = {
  general: undefined;
  chat: undefined;
  captain: { tab?: CaptainSettingsTab } | undefined;
  pipeline: undefined;
  recurrent: undefined;
  repos: { repoId?: string } | undefined;
  pricing: undefined;
  agents: { executor?: string; variant?: string } | undefined;
  plugins: undefined;
  computerUse: undefined;
  desktopExtensions: undefined;
  extensions: undefined;
  telegram: undefined;
};

export interface SettingsSectionDefinition {
  id: SettingsSectionType;
  icon: Icon;
  group: SettingsSectionGroup;
}

export const SETTINGS_SECTION_DEFINITIONS: SettingsSectionDefinition[] = [
  { id: 'general', icon: GearIcon, group: 'host' },
  { id: 'chat', icon: ChatTeardropTextIcon, group: 'host' },
  { id: 'captain', icon: AnchorIcon, group: 'host' },
  { id: 'pipeline', icon: FlowArrowIcon, group: 'host' },
  { id: 'recurrent', icon: ClockCountdownIcon, group: 'host' },
  { id: 'repos', icon: GitBranchIcon, group: 'host' },
  { id: 'agents', icon: CpuIcon, group: 'host' },
  { id: 'pricing', icon: CurrencyDollarIcon, group: 'host' },
  { id: 'plugins', icon: PackageIcon, group: 'host' },
  { id: 'computerUse', icon: DesktopIcon, group: 'host' },
  { id: 'desktopExtensions', icon: SquaresFourIcon, group: 'host' },
  { id: 'extensions', icon: PuzzlePieceIcon, group: 'host' },
  { id: 'telegram', icon: TelegramLogoIcon, group: 'host' },
];

export function isHostSpecificSettingsSection(
  type: SettingsSectionType
): boolean {
  return (
    SETTINGS_SECTION_DEFINITIONS.find((section) => section.id === type)
      ?.group === 'host'
  );
}

export function renderSettingsSection(
  type: SettingsSectionType,
  initialState?: SettingsSectionInitialState[SettingsSectionType],
  onClose?: () => void,
  onEditProfile?: (profile: SettingsSectionInitialState['agents']) => void
) {
  switch (type) {
    case 'general':
      return <GeneralSettingsSection />;
    case 'chat':
      return <ChatSettingsSection />;
    case 'captain':
      return (
        <CaptainSettingsSection
          onEditProfile={onEditProfile}
          initialState={initialState as SettingsSectionInitialState['captain']}
        />
      );
    case 'pipeline':
      return <PipelineSettingsSection />;
    case 'recurrent':
      return <RecurrentSettingsSection onClose={onClose} />;
    case 'repos':
      return (
        <ReposSettingsSection
          initialState={initialState as SettingsSectionInitialState['repos']}
        />
      );
    case 'pricing':
      return <PricingSettingsSection />;
    case 'agents':
      return (
        <AgentsSettingsSection
          initialState={initialState as SettingsSectionInitialState['agents']}
        />
      );
    case 'plugins':
      return <PluginsSettingsSection />;
    case 'computerUse':
      return <ComputerUseSection />;
    case 'desktopExtensions':
      return <DesktopExtensionsSection />;
    case 'extensions':
      return <ExtensionsSettingsSection />;
    case 'telegram':
      return <TelegramSettingsSection />;
    default:
      return <GeneralSettingsSection />;
  }
}
