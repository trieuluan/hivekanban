import { useEffect, useState, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PluginSettings, type SettingsView } from './PluginSettings';
import { PluginModels } from './PluginModels';
import { pluginsApi } from './pluginsApi';

type Props = {
  name: string;
  enabled: boolean;
  skills: ReactNode;
  mcp: ReactNode;
  dependencyCount?: number;
  skillCount: number;
  mcpCount: number;
  dependencies?: ReactNode;
  blocked?: boolean;
};

export function PluginSections({
  name,
  enabled,
  skills,
  mcp,
  dependencies,
  blocked,
  dependencyCount,
  skillCount,
  mcpCount,
}: Props) {
  const { t } = useTranslation('settings');
  const [data, setData] = useState<SettingsView | null>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const [selected, select] = useState('');
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    pluginsApi
      .settings(name)
      .then((value) => {
        if (active) {
          setData(value);
          setFailed(false);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [name, revision]);
  const sections = [
    {
      key: 'settings',
      title: t('settings.plugins.detail.configuration'),
      content: data ? (
        <PluginSettings name={name} enabled={enabled} initial={data} />
      ) : null,
    },
    { key: 'skills', title: 'Skills', count: skillCount, content: skills },
    { key: 'mcp', title: 'MCP', count: mcpCount, content: mcp },
    {
      key: 'dependencies',
      title: t('settings.plugins.detail.dependencies'),
      count: dependencyCount,
      content: dependencies,
    },
  ].filter((s) => s.content);
  const current = sections.find((s) => s.key === selected) ?? sections[0];
  const tabs = sections.length > 1;
  useEffect(() => {
    root.current
      ?.querySelectorAll<HTMLMediaElement>('[hidden] audio,[hidden] video')
      .forEach((el) => el.pause());
  }, [current?.key]);
  if (data === undefined && !failed)
    return (
      <div role="status" className="text-xs text-low">
        {t('settings.plugins.detail.loadingSettings')}
      </div>
    );
  return (
    <div ref={root} className="flex min-w-0 flex-1 flex-col gap-3">
      {!data && <PluginModels name={name} enabled={enabled} values={{}} />}
      {failed && (
        <button
          type="button"
          className="text-xs text-error"
          onClick={() => retry((n) => n + 1)}
        >
          {t('settings.plugins.detail.retrySettings')}
        </button>
      )}
      {tabs && (
        <div
          role="tablist"
          aria-label={name}
          className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg bg-secondary p-1"
        >
          {sections.map((s, index) => (
            <button
              key={s.key}
              id={id + s.key}
              type="button"
              role="tab"
              aria-selected={current === s}
              aria-controls={id + s.key + '-panel'}
              tabIndex={current === s ? 0 : -1}
              className={
                'shrink-0 rounded-md px-3 py-1 text-xs font-medium ' +
                (current === s
                  ? 'bg-panel text-high shadow-sm'
                  : 'text-normal hover:text-high')
              }
              onClick={() => select(s.key)}
              onKeyDown={(e) => {
                const n = sections.length;
                const target = (
                  {
                    ArrowLeft: (index + n - 1) % n,
                    ArrowRight: (index + 1) % n,
                    Home: 0,
                    End: n - 1,
                  } as Record<string, number>
                )[e.key];
                if (target === undefined) return;
                e.preventDefault();
                const next = sections[target]!;
                select(next.key);
                document.getElementById(id + next.key)?.focus();
              }}
            >
              {s.title}
              {s.count ? (
                <span className="ml-1.5 rounded-full bg-secondary px-1.5 py-0.5 text-2xs text-low">
                  {s.count}
                </span>
              ) : null}
              {s.key === 'dependencies' && blocked && (
                <span className="text-error"> ⚠</span>
              )}
            </button>
          ))}
        </div>
      )}
      {sections.map((s) => (
        <div
          key={s.key}
          hidden={s !== current}
          className={s === current ? 'flex flex-1 flex-col' : undefined}
          id={id + s.key + '-panel'}
          role={tabs ? 'tabpanel' : undefined}
          aria-labelledby={tabs ? id + s.key : undefined}
        >
          {s.content}
        </div>
      ))}
    </div>
  );
}
