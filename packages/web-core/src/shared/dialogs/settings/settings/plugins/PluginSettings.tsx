import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@vibe/ui/components/Popover';
import { PluginModels } from './PluginModels';
import { PluginAudioPreview } from './PluginAudioPreview';
import { useState, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@vibe/ui/components/Switch';
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  PlayIcon,
  InfoIcon,
  SlidersHorizontalIcon,
  GearSixIcon,
  EyeIcon,
  EyeSlashIcon,
  ShieldCheckIcon,
} from '@phosphor-icons/react';
import { pluginsApi } from './pluginsApi';

type Scalar = string | boolean | number | null;
type Profile = Record<string, Scalar> & { id: string; name: string };
type Values = Record<string, Scalar | Profile[]>;
export type SettingsView = {
  schema: {
    ui?: { fields: Record<string, Hint>; preview_label?: string | null };
    fields: {
      fields?: Field[];
      bind_keys?: string[];
      option_field?: string;
      key: string;
      label: string;
      kind: string;
      min: number | null;
      max: number | null;
      options: string[] | null;
      when: Record<string, string> | null;
      default: string | number | boolean | null;
      dynamic: boolean;
      depends_on: string | null;
    }[];
    preview: string | null;
  };
  values: Values;
  configured: string[];
};
type Hint = {
  help_by_value?: Record<string, string>;
  children?: Record<string, Hint>;
  hide_when?: Record<string, string[]>;
  model_path?: boolean;
  wide?: boolean;
  step?: number | null;
  unit?: string | null;
  group?: string | null;
  help?: string | null;
  multiline?: boolean;
  action_label?: string | null;
};
type Field = SettingsView['schema']['fields'][number];
type Choice = { id: string; label: string };
const input =
  'plugin-well min-w-0 w-full px-2.5 py-1.5 text-xs text-high focus:border-brand';
const button =
  'rounded-md border border-border bg-secondary px-2 py-1.5 text-xs text-high hover:border-brand disabled:opacity-50';

export function settingsPatch(
  fields: SettingsView['schema']['fields'],
  key: string,
  value: Values[string]
) {
  const patch: Values = { [key]: value };
  for (const field of fields)
    if (field.depends_on === key) patch[field.key] = field.default;
  return patch;
}

function hidden(hint: Hint | undefined, values: Values) {
  return Object.entries(hint?.hide_when ?? {}).some(([key, items]) =>
    items.includes(String(values[key]))
  );
}

export function visibleGroups(schema: SettingsView['schema'], values: Values) {
  const groups = new Map<string, Field[]>();
  for (const field of schema.fields) {
    if (!Object.entries(field.when ?? {}).every(([k, v]) => values[k] === v))
      continue;
    if (hidden(schema.ui?.fields[field.key], values)) continue;
    const group = schema.ui?.fields[field.key]?.group ?? '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(field);
  }
  return [...groups];
}

type Result = Awaited<ReturnType<typeof pluginsApi.settingsAction>>;

export function PluginSettings({
  name,
  enabled,
  initial,
}: {
  name: string;
  enabled: boolean;
  initial: SettingsView;
}) {
  const { t } = useTranslation('settings');
  const [shown, reveal] = useState('');
  const [data, setData] = useState(initial);
  const [changes, setChanges] = useState<Values>({});
  const [choices, setChoices] = useState<Record<string, Choice[]>>({});
  const [text, setText] = useState(initial.schema.preview ?? '');
  const [media, setMedia] = useState<Result>({});
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const id = useId();
  const { schema } = data;
  const values = { ...data.values, ...changes };
  const invalidProfiles = schema.fields.some((f) => {
    const entries = values[f.key];
    if (!Array.isArray(entries)) return false;
    const names = entries.map((item) => item.name.trim().toLowerCase());
    return names.includes('') || new Set(names).size !== names.length;
  });
  const dirty = Object.keys(changes).length > 0;
  function clear() {
    setMedia({});
    setError('');
    setSaved(false);
  }
  function edit(f: Field, value: Values[string]) {
    const patch = settingsPatch(schema.fields, f.key, value);
    const next = { ...changes, ...patch };
    for (const key of Object.keys(patch)) {
      if (
        (next[key] === data.values[key] &&
          !(f.depends_on && Object.hasOwn(next, f.depends_on))) ||
        (f.kind === 'secret' && value === '')
      )
        delete next[key];
    }
    setChanges(next);
    if (f.kind === 'profiles' && Array.isArray(value)) {
      const prev = values[f.key];
      if (
        Array.isArray(prev) &&
        prev[0]?.id === value[0]?.id &&
        value[0] &&
        f.option_field &&
        Object.keys(value[0]).every(
          (k) => k === f.option_field || prev[0][k] === value[0][k]
        )
      ) {
        clear();
        return;
      }
    }
    if (
      f.kind === 'profiles' ||
      f.kind === 'select' ||
      f.kind === 'secret' ||
      (f.kind === 'text' && !f.dynamic)
    ) {
      setChoices({});
      if (f.kind !== 'secret') reveal('');
    }
    clear();
  }
  async function run(action: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    clear();
    try {
      if (action === 'save') {
        setData(await pluginsApi.saveSettings(name, changes));
        setChanges({});
        setManualKey('');
        reveal('');
        setSaved(true);
      } else {
        const result = await pluginsApi.settingsAction(
          name,
          action,
          changes,
          action === 'preview' ? text : ''
        );
        if (action === 'preview') setMedia(result);
        else if (result.options) {
          setChoices({ ...choices, [action]: result.options });
          if (
            !result.options.length &&
            !schema.fields.some(
              (f) => f.kind === 'profiles' && f.key === action
            )
          )
            setError(t('settings.plugins.detail.emptyChoices'));
        }
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : t('settings.plugins.detail.actionError')
      );
    } finally {
      busyRef.current = false;
      setBusy('');
    }
  }
  function profiles(f: Field, hint: Hint | undefined, items: Profile[]) {
    const [active, ...rest] = items;
    const original = data.values[f.key];
    const before = Array.isArray(original)
      ? original.find((row) => row.id === active?.id)
      : undefined;
    const same = (f.bind_keys ?? []).every((k) => before?.[k] === active?.[k]);
    function add() {
      let n = items.length + 1;
      const label = () => t('settings.plugins.detail.newProfile', { n });
      while (
        items.some(
          (row) => row.name.trim().toLowerCase() === label().toLowerCase()
        )
      )
        n++;
      const entry: Profile = { id: crypto.randomUUID(), name: label() };
      for (const child of f.fields ?? [])
        if (child.default != null && child.key !== 'name')
          entry[child.key] = child.default;
      edit(f, [entry, ...items]);
    }
    function change(c: Field, value: Scalar) {
      const entry = { ...active, [c.key]: value };
      if (c.kind === 'secret' && value === '') delete entry[c.key];
      if (f.bind_keys?.includes(c.key)) {
        for (const child of f.fields ?? [])
          if (child.kind === 'secret') delete entry[child.key];
        if (f.option_field) entry[f.option_field] = '';
      }
      edit(f, [entry, ...rest]);
    }
    return (
      <div key={f.key} className="col-span-full space-y-2">
        <label htmlFor={id + f.key} className="text-xs font-medium text-normal">
          {f.label}
        </label>
        <div className="flex items-center gap-2">
          {active && (
            <select
              id={id + f.key}
              className={input}
              value={active.id}
              onChange={(e) => {
                const row = items.find((x) => x.id === e.target.value)!;
                edit(f, [row, ...items.filter((x) => x !== row)]);
              }}
            >
              {items.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={button + ' shrink-0'}
            disabled={items.length >= 32}
            onClick={add}
          >
            {t('settings.plugins.detail.addProfile')}
          </button>
          {active && (
            <button
              type="button"
              className={button + ' shrink-0 text-error'}
              onClick={() => edit(f, rest)}
            >
              {t('settings.plugins.detail.removeProfile')}
            </button>
          )}
        </div>
        {active && (
          <div className="plugin-grid" key={active.id}>
            {f.fields?.map((c) => {
              const childHint = hint?.children?.[c.key];
              if (
                hidden(childHint, active) ||
                Object.entries(c.when ?? {}).some(([k, v]) => active[k] !== v)
              )
                return null;
              const action = f.key + '.' + c.key;
              const configured =
                same &&
                data.configured.includes(f.key + ':' + active.id + ':' + c.key);
              return controlField(
                { ...c, key: action, dynamic: c.key === f.option_field },
                childHint,
                active[c.key],
                configured,
                (_, value) => change(c, value)
              );
            })}
          </div>
        )}
        {hint?.help && <p className="text-xs text-low">{hint.help}</p>}
        {active && f.dynamic && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!enabled || invalidProfiles}
              className={button}
              onClick={() => void run(f.key)}
            >
              {hint?.action_label ?? t('settings.plugins.detail.checkProfile')}
            </button>
            {busy === f.key ? (
              <ArrowClockwiseIcon size={15} className="animate-spin" />
            ) : (
              choices[f.key] && (
                <span role="status" className="text-success">
                  {t('settings.plugins.detail.connected')}
                </span>
              )
            )}
          </div>
        )}
      </div>
    );
  }
  function field(f: Field) {
    const hint = schema.ui?.fields[f.key];
    const raw = values[f.key];
    if (f.kind === 'profiles')
      return profiles(f, hint, Array.isArray(raw) ? raw : []);
    return controlField(
      f,
      hint,
      Array.isArray(raw) ? undefined : raw,
      data.configured.includes(f.key),
      edit
    );
  }
  function controlField(
    f: Field,
    hint: Hint | undefined,
    raw: Scalar | undefined,
    hasSecret: boolean,
    edit: (f: Field, value: Scalar) => void
  ) {
    const value = raw ?? '';
    const help = hint?.help_by_value?.[String(value)] ?? hint?.help;
    const compactHelp = help && (f.kind === 'select' || f.kind === 'boolean');
    const secret = f.kind === 'secret';
    const configured = secret && hasSecret;
    const options = choices[f.key];
    const range =
      f.kind === 'number' &&
      f.min != null &&
      f.max != null &&
      f.min < f.max &&
      !!hint?.step;
    const control = id + f.key;
    return (
      <div
        key={f.key}
        className={
          'plugin-field min-w-0 space-y-1 ' +
          (range ? 'plugin-range ' : '') +
          (hint?.wide || hint?.multiline || f.dynamic || f.kind === 'boolean'
            ? 'col-span-full'
            : '')
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <label
              className="text-xs font-medium text-normal break-words"
              htmlFor={control}
            >
              {f.label}
            </label>
            {compactHelp && (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={help}
                    className="rounded p-0.5 text-low hover:text-high"
                  >
                    <InfoIcon size={14} />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="max-w-72 text-xs">
                  {help}
                </PopoverContent>
              </Popover>
            )}
          </div>
          {f.kind === 'boolean' && (
            <Switch
              id={control}
              disabled={!!busy}
              checked={!!value}
              onCheckedChange={(on) => edit(f, on)}
            />
          )}
          {options?.length ? (
            <span className="text-2xs text-low">
              {t('settings.plugins.detail.optionsCount', {
                count: options.length,
              })}
            </span>
          ) : null}
          {configured && (
            <button
              type="button"
              className="shrink-0 text-xs text-error"
              onClick={() => edit(f, raw === null ? '' : null)}
            >
              {raw === null
                ? t('settings.plugins.detail.removing')
                : t('settings.plugins.detail.deleteKey')}
            </button>
          )}
          {range && (
            <div className="flex shrink-0 items-center gap-2">
              <output
                htmlFor={control}
                className="plugin-well px-1.5 font-mono text-xs font-medium text-high"
              >
                {value}
                {hint.unit}
              </output>
              <button
                type="button"
                className="text-low hover:text-high disabled:opacity-40"
                disabled={value === f.default}
                aria-label={t('settings.plugins.detail.resetField', {
                  name: f.label,
                })}
                onClick={() => edit(f, f.default)}
              >
                <ArrowCounterClockwiseIcon size={14} />
              </button>
            </div>
          )}
        </div>
        {f.kind !== 'boolean' && (
          <div className="flex items-center gap-2">
            {f.options ? (
              <select
                id={control}
                className={input}
                value={String(value)}
                onChange={(e) => edit(f, e.target.value)}
              >
                {f.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : range ? (
              <input
                id={control}
                type="range"
                className="plugin-slider w-full cursor-pointer accent-brand"
                style={
                  {
                    '--filled':
                      ((Number(value) - f.min!) / (f.max! - f.min!)) * 100 +
                      '%',
                  } as React.CSSProperties
                }
                min={f.min ?? undefined}
                max={f.max ?? undefined}
                step={hint.step ?? undefined}
                value={Number(value)}
                onChange={(e) => edit(f, e.target.valueAsNumber)}
              />
            ) : hint?.multiline && f.kind === 'text' && !f.dynamic ? (
              <textarea
                id={control}
                className={input}
                rows={3}
                value={String(value)}
                onChange={(e) => edit(f, e.target.value)}
              />
            ) : (
              <input
                id={control}
                type={
                  secret && shown !== f.key
                    ? 'password'
                    : f.kind === 'number'
                      ? 'number'
                      : 'text'
                }
                autoComplete={secret ? 'new-password' : 'off'}
                className={input}
                min={f.min ?? undefined}
                max={f.max ?? undefined}
                step="any"
                list={options?.length ? control + '-list' : undefined}
                placeholder={
                  configured && raw === undefined
                    ? '••••••••'
                    : f.dynamic
                      ? t('settings.plugins.detail.defaultId')
                      : ''
                }
                value={String(value)}
                onChange={(e) =>
                  edit(
                    f,
                    f.kind === 'number' && e.target.value !== ''
                      ? Number(e.target.value)
                      : e.target.value
                  )
                }
              />
            )}
            {secret && value !== '' && (
              <button
                type="button"
                aria-label={
                  shown === f.key
                    ? t('settings.plugins.detail.mask')
                    : t('settings.plugins.detail.reveal')
                }
                onClick={() => reveal(shown === f.key ? '' : f.key)}
              >
                {shown === f.key ? <EyeSlashIcon /> : <EyeIcon />}
              </button>
            )}
            {options?.length ? (
              <datalist id={control + '-list'}>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </datalist>
            ) : null}
            {f.dynamic && (
              <button
                type="button"
                aria-label={
                  hint?.action_label || t('settings.plugins.detail.loadList')
                }
                title={
                  hint?.action_label || t('settings.plugins.detail.loadList')
                }
                className={button + ' inline-flex shrink-0 items-center'}
                disabled={!enabled || invalidProfiles}
                onClick={() => void run(f.key)}
              >
                <ArrowClockwiseIcon
                  className={busy === f.key ? 'animate-spin' : ''}
                  size={15}
                />
              </button>
            )}
          </div>
        )}
        {range && (
          <div className="flex justify-between font-mono text-2xs text-low">
            <span>
              {f.min}
              {hint.unit}
            </span>
            <span>
              {f.max}
              {hint.unit}
            </span>
          </div>
        )}
        {help && !compactHelp && (
          <p className="col-span-full text-xs text-low">{help}</p>
        )}
      </div>
    );
  }
  const groups = visibleGroups(schema, values);
  const visible = groups.flatMap(([, fields]) => fields);
  const selector =
    visible.find(
      (f) =>
        f.kind === 'select' &&
        visible.some((child) => child.depends_on === f.key)
    ) ?? visible.find((f) => f.kind === 'select');
  const paths = visible.filter(
    (f) =>
      schema.ui?.fields[f.key]?.model_path &&
      f.kind === 'text' &&
      f.default === ''
  );
  const [manualKey, setManualKey] = useState('');
  const pathKey = paths.map((f) => f.key).join(',');
  const manual =
    !!pathKey && (manualKey === pathKey || paths.some((f) => values[f.key]));
  function switchSource(files: boolean) {
    setManualKey(files ? pathKey : '');
    const next = { ...changes };
    for (const f of paths) {
      if (files || !data.values[f.key]) delete next[f.key];
      else next[f.key] = '';
    }
    setChanges(next);
    setChoices({});
    clear();
  }
  const models = (
    <PluginModels
      key="managed-models"
      name={name}
      enabled={enabled}
      values={values}
      onlyActive={manual}
    />
  );
  const previewLabel =
    schema.ui?.preview_label || t('settings.plugins.detail.previewAction');
  return (
    <>
      {' '}
      <fieldset
        disabled={!!busy}
        className="min-w-0 flex-1 space-y-2.5 pb-3 text-xs"
      >
        {groups.map(([group, fields]) => (
          <div key={group} className="plugin-group space-y-2">
            {(group || fields.some((f) => schema.ui?.fields[f.key]?.step)) && (
              <h4 className="flex items-center gap-2 text-sm font-semibold text-high">
                {fields.some((f) => schema.ui?.fields[f.key]?.step) ? (
                  <SlidersHorizontalIcon size={16} className="text-brand" />
                ) : (
                  <GearSixIcon size={16} className="text-brand" />
                )}
                {group || t('settings.plugins.adjustments')}
              </h4>
            )}
            <div className="plugin-grid">
              {fields.map((f) => {
                if (!pathKey && f === selector) return [field(f), models];
                if (!paths.includes(f)) return field(f);
                if (f !== paths[0]) return null;
                return (
                  <div key={pathKey} className="col-span-full space-y-2">
                    <div className="flex flex-wrap gap-4">
                      {[false, true].map((files) => (
                        <button
                          type="button"
                          key={String(files)}
                          aria-pressed={files === manual}
                          className="rounded py-1 text-normal hover:text-high aria-pressed:font-semibold aria-pressed:text-brand"
                          onClick={() => {
                            if (files !== manual) switchSource(files);
                          }}
                        >
                          {files
                            ? t('settings.plugins.manualFiles')
                            : t('settings.plugins.managedFiles')}
                        </button>
                      ))}
                    </div>
                    {manual && paths.map(field)}
                    {models}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {!pathKey && !selector && models}
        {schema.preview != null && (
          <div className="plugin-group plugin-preview">
            <div className="col-span-full flex items-center justify-between">
              <label
                htmlFor={id + '-sample'}
                className="inline-flex items-center gap-2 font-semibold text-high"
              >
                <PlayIcon className="text-brand" size={16} />
                {t('settings.plugins.detail.sample')}
              </label>
              <span className="text-xs tabular-nums text-low">
                {text.length}/300
              </span>
            </div>
            <textarea
              id={id + '-sample'}
              maxLength={300}
              rows={1}
              className={input}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                clear();
              }}
            />
            <div className="flex flex-wrap items-center justify-end gap-3">
              {media.audio && (
                <PluginAudioPreview src={media.audio} label={previewLabel} />
              )}
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-md border border-brand/40 bg-brand/10 px-2 py-1 text-xs font-medium text-brand hover:bg-brand/20 disabled:opacity-50"
                disabled={!enabled || invalidProfiles || !text.trim()}
                onClick={() => void run('preview')}
              >
                <PlayIcon weight="fill" size={14} />
                {busy === 'preview'
                  ? t('settings.plugins.detail.generating')
                  : previewLabel}
              </button>
            </div>
            {media.image && (
              <img
                alt={previewLabel}
                src={media.image}
                className="max-h-60 max-w-full rounded-md"
              />
            )}
            {media.video && (
              <video
                controls
                src={media.video}
                aria-label={previewLabel}
                className="max-h-60 w-full rounded-md"
              />
            )}
            <p className="col-span-full flex items-center gap-1.5 text-2xs text-low">
              <ShieldCheckIcon size={14} className="shrink-0" />
              {t('settings.plugins.detail.privacy')}
            </p>
          </div>
        )}
        {invalidProfiles && (
          <p role="alert" className="text-error">
            {t('settings.plugins.detail.invalidProfile')}
          </p>
        )}
        {error && (
          <p role="alert" className="break-words text-error">
            {error}
          </p>
        )}
      </fieldset>
      <div className="plugin-footer flex flex-wrap items-center justify-end gap-2 text-xs">
        <span
          role="status"
          className="mr-auto inline-flex items-center gap-2 text-xs text-normal"
        >
          {dirty && <span className="size-1.5 rounded-full bg-brand" />}
          {dirty
            ? t('settings.plugins.detail.unsaved')
            : saved
              ? t('settings.plugins.notice.saved')
              : t('settings.plugins.detail.noChanges')}
        </span>
        {dirty && (
          <button
            type="button"
            className={button}
            disabled={!!busy}
            onClick={() => {
              setChanges({});
              setManualKey('');
              reveal('');
              setChoices({});
              clear();
            }}
          >
            {t('settings.plugins.detail.undo')}
          </button>
        )}
        <button
          type="button"
          disabled={!!busy || !dirty || invalidProfiles}
          className="rounded-md bg-brand px-3 py-1.5 font-semibold text-on-brand disabled:opacity-50"
          onClick={() => void run('save')}
        >
          {busy === 'save'
            ? t('settings.plugins.detail.saving')
            : t('settings.plugins.detail.saveSettings')}
        </button>
      </div>
    </>
  );
}
