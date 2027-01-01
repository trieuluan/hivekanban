import { PluginScopeEditor } from './PluginScopeEditor';
import { PluginDependencies, useDependencies } from './PluginDependencies';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginView } from 'shared/types';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from '@vibe/ui/components/KeyboardDialog';
import { pluginsApi } from './pluginsApi';
import { PluginDetail } from './PluginDetail';
import { useNotice, errorText } from './pluginNotice';

export function DependencyProvider({
  name,
  close,
}: {
  name: string;
  close: () => void;
}) {
  const { t } = useTranslation('settings');
  const [plugin, setPlugin] = useState<PluginView>();
  const [notice, notify] = useNotice();
  const load = useCallback(async () => {
    const found = (await pluginsApi.list()).find((p) => p.name === name);
    if (!found) throw Error(name);
    setPlugin(found);
  }, [name]);
  useEffect(() => {
    void load().catch((e) => notify({ kind: 'error', text: errorText(e) }));
  }, [load, notify]);
  const check = useDependencies(plugin ?? null);
  return (
    <Dialog
      className="max-w-[720px]"
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            {t('settings.plugins.deps.shared')}
          </DialogDescription>
        </DialogHeader>
        {notice && <p role="status">{notice.text}</p>}
        {plugin && (
          <>
            <PluginScopeEditor
              key={`scope:${plugin.name}:${plugin.asset_hash}`}
              plugin={plugin}
              onChanged={load}
              notify={notify}
            />
            <PluginDetail
              key={`detail:${plugin.name}:${plugin.asset_hash}`}
              dependencies={
                check.needed ? <PluginDependencies check={check} /> : null
              }
              plugin={plugin}
              onChanged={load}
              notify={notify}
            />
          </>
        )}
        <button
          className="rounded-sm border border-border px-3 py-2 text-sm"
          type="button"
          onClick={close}
        >
          {t('settings.plugins.deps.back')}
        </button>
      </DialogContent>
    </Dialog>
  );
}
