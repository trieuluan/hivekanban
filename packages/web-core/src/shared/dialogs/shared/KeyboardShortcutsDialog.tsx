import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { GearIcon } from '@phosphor-icons/react';
import { create, useModal } from '@ebay/nice-modal-react';
import { defineModal, type NoProps } from '@/shared/lib/modals';

import { useUserSystem } from '@/shared/hooks/useUserSystem';
import { cn } from '@/shared/lib/utils';
import {
  sequentialBindings,
  formatSequentialKeys,
  Scope,
} from '@/shared/keyboard/registry';
import { isMac, getModifierKey } from '@/shared/lib/platform';
import { Tooltip } from '@vibe/ui/components/Tooltip';
import { Dialog, DialogTitle } from '@vibe/ui/components/KeyboardDialog';

interface ShortcutItem {
  keys: string | string[];
  description: string;
  hasScope?: boolean;
  useHintKey?: boolean;
}

interface ShortcutGroup {
  name: string;
  shortcuts: ShortcutItem[];
}

function useShortcutGroups(): ShortcutGroup[] {
  const { config } = useUserSystem();
  const { t } = useTranslation('common');
  const sendShortcut = config?.send_message_shortcut ?? 'ModifierEnter';

  return useMemo(() => {
    const mod = getModifierKey();
    const enterKey = isMac() ? '↩' : 'Enter';

    // Quick Actions - single key shortcuts
    const quickActions: ShortcutGroup = {
      name: t('shortcuts.groups.quickActions'),
      shortcuts: [
        { keys: '?', description: t('shortcuts.actions.showHelp') },
        { keys: 'Esc', description: t('shortcuts.actions.closeCancel') },
        { keys: 'C', description: t('shortcuts.actions.createNewTask') },
        { keys: 'D', description: t('shortcuts.actions.deleteSelected') },
        { keys: '/', description: t('shortcuts.actions.focusSearch') },
      ],
    };

    // Navigation - Vim-style
    const navigation: ShortcutGroup = {
      name: t('shortcuts.groups.navigation'),
      shortcuts: [
        { keys: 'J', description: t('shortcuts.actions.moveDown') },
        { keys: 'K', description: t('shortcuts.actions.moveUp') },
        { keys: 'H', description: t('shortcuts.actions.moveLeft') },
        { keys: 'L', description: t('shortcuts.actions.moveRight') },
      ],
    };

    const modifiers: ShortcutGroup = {
      name: t('shortcuts.groups.modifiers'),
      shortcuts: [
        {
          keys: [mod, 'K'],
          description: t('shortcuts.actions.openCommandBar'),
        },
        {
          keys: [mod, 'E'],
          description: t('shortcuts.actions.formatInlineCode'),
        },
        sendShortcut === 'Enter'
          ? {
              keys: enterKey,
              description: t('shortcuts.actions.sendMessage'),
              useHintKey: true,
            }
          : {
              keys: [mod, enterKey],
              description: t('shortcuts.actions.sendMessage'),
              useHintKey: true,
            },
      ],
    };

    // Group sequential bindings by their first key
    const sequentialByFirstKey = new Map<string, ShortcutItem[]>();
    for (const binding of sequentialBindings) {
      const firstKey = binding.keys[0];
      if (!sequentialByFirstKey.has(firstKey)) {
        sequentialByFirstKey.set(firstKey, []);
      }
      const hasWorkspaceScope =
        binding.scopes?.includes(Scope.WORKSPACE) ?? false;

      sequentialByFirstKey.get(firstKey)!.push({
        keys: formatSequentialKeys(binding.keys),
        description: t(
          `shortcuts.actions.${binding.actionId}`,
          binding.description
        ),
        hasScope: hasWorkspaceScope,
      });
    }

    // Create named groups for sequential shortcuts
    const sequentialGroups: ShortcutGroup[] = [
      {
        name: t('shortcuts.groups.goTo'),
        shortcuts: sequentialByFirstKey.get('g') || [],
      },
      {
        name: t('shortcuts.groups.workspace'),
        shortcuts: sequentialByFirstKey.get('w') || [],
      },
      {
        name: t('shortcuts.groups.view'),
        shortcuts: sequentialByFirstKey.get('v') || [],
      },
      {
        name: t('shortcuts.groups.issues'),
        shortcuts: sequentialByFirstKey.get('i') || [],
      },
      {
        name: t('shortcuts.groups.git'),
        shortcuts: sequentialByFirstKey.get('x') || [],
      },
      {
        name: t('shortcuts.groups.yank'),
        shortcuts: sequentialByFirstKey.get('y') || [],
      },
      {
        name: t('shortcuts.groups.toggle'),
        shortcuts: sequentialByFirstKey.get('t') || [],
      },
      {
        name: t('shortcuts.groups.run'),
        shortcuts: sequentialByFirstKey.get('r') || [],
      },
    ].filter((g) => g.shortcuts.length > 0);

    return [quickActions, navigation, modifiers, ...sequentialGroups];
  }, [sendShortcut, t]);
}

function ShortcutRow({ item }: { item: ShortcutItem }) {
  const { t } = useTranslation('common');
  const keysArray = Array.isArray(item.keys) ? item.keys : [item.keys];

  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-normal text-sm flex items-center gap-1">
        {item.description}
        {item.hasScope && (
          <span className="text-low text-xs">{t('shortcuts.inWorkspace')}</span>
        )}
        {item.useHintKey && (
          <Tooltip content={t('shortcuts.configurableHint')} side="top">
            <GearIcon className="size-icon-xs text-low cursor-help" />
          </Tooltip>
        )}
      </span>
      <div className="flex items-center gap-1">
        {keysArray.map((key, i) => (
          <kbd
            key={i}
            className={cn(
              'inline-flex items-center justify-center',
              'min-w-[24px] h-6 px-1.5',
              'rounded-sm border border-border bg-secondary',
              'font-ibm-plex-mono text-xs text-high'
            )}
          >
            {key}
          </kbd>
        ))}
      </div>
    </div>
  );
}

function ShortcutSection({ group }: { group: ShortcutGroup }) {
  return (
    <div className="mb-6">
      <h3 className="text-sm font-medium text-high mb-2 border-b border-border pb-1">
        {group.name}
      </h3>
      <div className="space-y-1">
        {group.shortcuts.map((shortcut, i) => (
          <ShortcutRow key={i} item={shortcut} />
        ))}
      </div>
    </div>
  );
}

const KeyboardShortcutsDialogImpl = create<NoProps>(() => {
  const { t } = useTranslation('common');
  const modal = useModal();
  const groups = useShortcutGroups();

  const handleClose = () => {
    modal.resolve();
    modal.hide();
    modal.remove();
  };

  return (
    <Dialog
      open={modal.visible}
      onOpenChange={(open) => !open && handleClose()}
      className="max-w-[700px] max-h-[80vh] gap-0 overflow-hidden rounded-sm bg-panel/95 p-0 backdrop-blur-sm"
    >
      <DialogTitle className="border-b border-border p-4 pr-12 text-lg text-high">
        {t('shortcuts.title')}
      </DialogTitle>
      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
          {groups.map((group, i) => (
            <ShortcutSection key={i} group={group} />
          ))}
        </div>
        <p className="mt-4 border-t border-border pt-4 text-center text-xs text-low">
          {t('shortcuts.sequentialHint')}
        </p>
      </div>
    </Dialog>
  );
});

export const KeyboardShortcutsDialog = defineModal<void, void>(
  KeyboardShortcutsDialogImpl
);
