import { useId, useMemo } from 'react';
import { create } from 'zustand';
import type { PlanReviewResponse } from '@/shared/lib/api';
import { extractPlanOptionChips } from '@/shared/lib/planWorkflow';
import { cn } from '@/shared/lib/utils';

type Draft = { key: string; note: string; selections: number[][] };
// Keep drafts separate per published snapshot, in memory, across review surfaces.
const useDrafts = create<Record<string, Draft>>(() => ({}));

export function usePlanChoices(
  issue: string | undefined | null,
  review?: PlanReviewResponse
) {
  const snapshot = review?.snapshot;
  const key =
    snapshot &&
    JSON.stringify([
      snapshot.workspace,
      snapshot.execution,
      snapshot.revision,
      snapshot.version,
    ]);
  const groups = review?.choices;
  const draftId = issue && key ? issue + ':' + key : undefined;
  const saved = useDrafts((s) => (draftId ? s[draftId] : undefined));
  const draft = useMemo(
    () =>
      key && saved?.key === key
        ? saved
        : {
            key: key ?? '',
            note: '',
            selections: groups?.map(() => []) ?? [],
          },
    [key, saved, groups]
  );
  const update = (patch: Partial<Draft>) => {
    if (draftId) useDrafts.setState({ [draftId]: { ...draft, ...patch } });
  };
  const clear = () => {
    if (draftId && useDrafts.getState()[draftId]?.key === key) {
      const next = { ...useDrafts.getState() };
      delete next[draftId];
      useDrafts.setState(next, true);
    }
  };
  const missing =
    groups?.some((g, i) => g.required && !draft.selections[i]?.length) ?? false;
  return {
    groups,
    missing,
    note: draft.note,
    selections: draft.selections,
    setNote: (note: string) => update({ note }),
    select: (index: number, values: number[]) =>
      update({
        selections: draft.selections.map((old, i) =>
          i === index ? values : old
        ),
      }),
    clear,
    markdown: review?.markdown,
  };
}

export function PlanChoices({
  decision,
  vi,
  disabled,
  revisionOnly = false,
}: {
  decision: ReturnType<typeof usePlanChoices>;
  vi: boolean;
  disabled: boolean;
  revisionOnly?: boolean;
}) {
  const id = useId();
  const { groups, selections, select, markdown, note, setNote } = decision;
  const chips = useMemo(
    () => (!groups?.length && markdown ? extractPlanOptionChips(markdown) : []),
    [groups, markdown]
  );
  if (!groups?.length)
    return chips.length ? (
      <div className="flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <button
            type="button"
            key={chip}
            disabled={disabled || note.length + chip.length + 2 > 4000}
            onClick={() =>
              setNote([note.trimEnd(), chip + '.'].filter(Boolean).join(' '))
            }
            className="rounded-full border border-brand/40 bg-brand/10 px-2 py-1 text-xs text-brand hover:bg-brand/20"
          >
            + {chip}
          </button>
        ))}
      </div>
    ) : null;
  return (
    <div className="space-y-2 text-xs">
      {groups.map((group, i) => {
        const picks = selections[i] ?? [];
        const required = group.required && !revisionOnly;
        return (
          <fieldset
            key={group.label}
            disabled={disabled}
            className="min-w-0 space-y-1"
          >
            <legend className="w-full break-words font-semibold text-high">
              {group.label === 'Options' && vi
                ? 'Phương án triển khai'
                : group.label}
              <span
                className={cn(
                  'ml-2 font-normal',
                  required && !picks.length ? 'text-brand' : 'text-low'
                )}
              >
                {required
                  ? vi
                    ? 'Bắt buộc khi duyệt'
                    : 'Required to approve'
                  : vi
                    ? 'Tuỳ chọn'
                    : 'Optional'}
                {group.multiple &&
                  (vi ? ' · Chọn nhiều' : ' · Select multiple')}
              </span>
            </legend>
            {group.options.map((label, j) => {
              const checked = picks.includes(j);
              return (
                <label
                  key={label}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 focus-within:ring-1 focus-within:ring-brand',
                    checked
                      ? 'border-brand bg-brand/10 text-high'
                      : 'border-border bg-secondary/40 text-normal hover:bg-secondary'
                  )}
                >
                  <input
                    type={group.multiple ? 'checkbox' : 'radio'}
                    name={id + '-' + i}
                    checked={checked}
                    onChange={() =>
                      select(
                        i,
                        group.multiple
                          ? checked
                            ? picks.filter((v) => v !== j)
                            : [...picks, j]
                          : [j]
                      )
                    }
                    className="shrink-0 accent-brand"
                  />
                  <span className="min-w-0 break-words">{label}</span>
                  {group.recommended === label && (
                    <span className="ml-auto shrink-0 text-brand">
                      {vi ? 'Khuyên dùng' : 'Recommended'}
                    </span>
                  )}
                </label>
              );
            })}
            {!group.multiple && picks.length > 0 && (
              <button
                type="button"
                onClick={() => select(i, [])}
                className="text-low hover:text-high"
              >
                {vi ? 'Bỏ chọn' : 'Clear selection'}
              </button>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
