import { useEffect, useState } from 'react';
import { pluginsApi } from './pluginsApi';

type Values = Record<string, string | boolean | number | null>;
export type SettingsView = {
  schema: {
    fields: {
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
type Choice = { id: string; label: string };
const input =
  'min-w-0 w-full rounded-sm border border-border bg-primary px-3 py-2 text-normal focus:border-brand';
const button =
  'rounded-sm border border-border bg-secondary px-3 py-2 text-normal hover:border-brand disabled:opacity-50';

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

export function PluginSettings({
  name,
  enabled,
}: {
  name: string;
  enabled: boolean;
}) {
  const [data, setData] = useState<SettingsView | null>(null);
  const [changes, setChanges] = useState<Values>({});
  const [choices, setChoices] = useState<Record<string, Choice[]>>({});
  const [text, setText] = useState('');
  const [audio, setAudio] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    pluginsApi
      .settings(name)
      .then((value) => {
        if (active) {
          setData(value);
          setText(value?.schema.preview ?? '');
        }
      })
      .catch(() => {
        if (active) setError('Không tải được cấu hình tiện ích.');
      });
    return () => {
      active = false;
    };
  }, [name]);
  if (!data)
    return error ? (
      <p role="alert" className="text-error">
        {error}
      </p>
    ) : null;
  const values = { ...data.values, ...changes };
  const edit = (key: string, value: Values[string]) => {
    const patch = settingsPatch(data.schema.fields, key, value);
    setChoices((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([id]) => !(id !== key && Object.hasOwn(patch, id))
        )
      )
    );
    setChanges({ ...changes, ...patch });
    setAudio('');
    setSaved(false);
    setError('');
  };
  async function run(action: string) {
    setBusy(action);
    setError('');
    setSaved(false);
    setAudio('');
    try {
      if (action === 'save') {
        setData(await pluginsApi.saveSettings(name, changes));
        setChanges({});
        setSaved(true);
      } else {
        const result = await pluginsApi.settingsAction(
          name,
          action,
          changes,
          action === 'preview' ? text : ''
        );
        if (result.audio) setAudio(result.audio);
        if (result.options) {
          setChoices({ ...choices, [action]: result.options });
          if (!result.options.length)
            setError('Không tìm thấy lựa chọn phù hợp.');
        }
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Không thể thực hiện thao tác.'
      );
    } finally {
      setBusy('');
    }
  }
  return (
    <fieldset
      disabled={!!busy}
      className="space-y-3 rounded-md border border-border bg-panel p-4 text-base"
    >
      <legend className="px-1 font-medium text-high">Cấu hình tiện ích</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {data.schema.fields
          .filter((f) =>
            Object.entries(f.when ?? {}).every(([k, v]) => values[k] === v)
          )
          .map((f) => {
            const value = values[f.key] ?? '';
            const secret = f.kind === 'secret';
            const options = choices[f.key];
            return (
              <div key={f.key} className="space-y-1">
                <label className="flex flex-col gap-1 text-normal">
                  {f.label}
                  {f.kind === 'boolean' ? (
                    <input
                      className="self-start accent-brand"
                      type="checkbox"
                      checked={!!value}
                      onChange={(e) => edit(f.key, e.target.checked)}
                    />
                  ) : f.options ? (
                    <select
                      className={input}
                      value={String(value)}
                      onChange={(e) => edit(f.key, e.target.value)}
                    >
                      {f.options.map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  ) : options?.length ? (
                    <select
                      className={input}
                      value={String(value)}
                      onChange={(e) => edit(f.key, e.target.value)}
                    >
                      <option value="">Mặc định</option>
                      {value && !options.some((o) => o.id === value) && (
                        <option value={String(value)}>{value}</option>
                      )}
                      {options.map((o) => (
                        <option value={o.id} key={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={
                        secret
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
                      placeholder={
                        secret &&
                        data.configured.includes(f.key) &&
                        changes[f.key] === undefined
                          ? 'Đã lưu ••••••'
                          : f.dynamic
                            ? 'Mặc định hoặc nhập ID'
                            : ''
                      }
                      value={String(value)}
                      onChange={(e) =>
                        edit(
                          f.key,
                          f.kind === 'number'
                            ? e.target.value === ''
                              ? ''
                              : Number(e.target.value)
                            : e.target.value
                        )
                      }
                    />
                  )}
                </label>
                {secret && data.configured.includes(f.key) && (
                  <button
                    type="button"
                    className="text-xs text-error"
                    onClick={() => edit(f.key, null)}
                  >
                    {changes[f.key] === null ? 'Sẽ xóa khi lưu' : 'Xóa khóa'}
                  </button>
                )}
                {f.dynamic && (
                  <button
                    type="button"
                    className={button}
                    disabled={!enabled}
                    onClick={() => void run(f.key)}
                  >
                    {busy === f.key ? 'Đang tải…' : 'Tải danh sách'}
                  </button>
                )}
              </div>
            );
          })}
      </div>
      {data.schema.preview && (
        <div className="space-y-2">
          <label className="block text-normal">
            Nội dung nghe thử
            <textarea
              maxLength={300}
              rows={2}
              className={input}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setAudio('');
              }}
            />
          </label>
          <p className="text-xs text-low">
            Tiện ích chạy trên máy. Dịch vụ trực tuyến sẽ nhận văn bản và có thể
            tính phí.
          </p>
          <button
            type="button"
            className={button}
            disabled={!enabled || !text.trim()}
            onClick={() => void run('preview')}
          >
            {busy === 'preview' ? 'Đang tạo âm thanh…' : 'Nghe thử'}
          </button>
          {audio && (
            <audio
              controls
              src={audio}
              className="w-full"
              aria-label="Bản nghe thử"
            />
          )}
        </div>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={!Object.keys(changes).length}
          className="rounded-sm bg-brand px-4 py-2 font-medium text-on-brand disabled:opacity-50"
          onClick={() => void run('save')}
        >
          {busy === 'save' ? 'Đang lưu…' : 'Lưu cấu hình'}
        </button>
        {saved && <span role="status">Đã lưu</span>}
        {error && (
          <span role="alert" className="text-error">
            {error}
          </span>
        )}
      </div>
    </fieldset>
  );
}
