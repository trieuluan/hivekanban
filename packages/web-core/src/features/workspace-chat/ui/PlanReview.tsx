import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { kanbanApi } from '@/shared/lib/api';
import { useUniversalPlanStore } from '@/shared/stores/useUniversalPlanStore';

type Review = Awaited<ReturnType<typeof kanbanApi.planReview>>;

// Only an explicit click on the fetched revision can initiate a decision.
// Never consume a generated suggestion or a synthetic conversation entry.
export function PlanReview({
  issue,
  label,
  vi,
  openInitially = false,
  onClose,
}: {
  issue: string;
  label: string;
  vi: boolean;
  openInitially?: boolean;
  onClose?: () => void;
}) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(openInitially);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    dialog.current?.showModal();
    setError('');
    setReview(undefined);
    void kanbanApi
      .planReview(issue)
      .then((data) => {
        if (active) setReview(data);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [issue, open]);
  function close() {
    if (locked.current) return;
    setOpen(false);
    onClose?.();
  }
  async function decide(approve: boolean) {
    if (!review || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await kanbanApi.decidePlan(issue, review.snapshot, approve);
      useUniversalPlanStore
        .getState()
        .setPlanMode(review.snapshot.workspace, !approve);
      dialog.current?.close();
      setOpen(false);
      onClose?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setReview(undefined);
    } finally {
      locked.current = false;
      setBusy(false);
      for (const key of [
        ['issue', issue],
        ['plan-runs'],
        ['artifacts', issue],
        ['workbench-artifact-text', issue],
      ])
        void client.invalidateQueries({ queryKey: key });
    }
  }
  return (
    <>
      {!openInitially && (
        <button
          type="button"
          className="rounded-md border border-brand/40 px-2 py-1 text-sm text-brand"
          onClick={() => setOpen(true)}
        >
          {vi ? 'Xem và duyệt plan' : 'Review plan'} · {label}
        </button>
      )}
      {open && (
        <dialog
          ref={dialog}
          aria-label={label}
          onClose={close}
          onCancel={(e) => {
            if (busy) e.preventDefault();
          }}
          className="m-auto w-[min(760px,90vw)] rounded-xl border border-border bg-panel p-4 text-normal backdrop:bg-black/50"
        >
          <div className="flex max-h-[78vh] flex-col gap-3">
            <strong>{label}</strong>
            {error ? (
              <p role="alert" className="text-error">
                {error}
              </p>
            ) : review ? (
              <>
                <div className="text-sm text-low">
                  {review.snapshot.bases
                    .map(([, sha]) => sha.slice(0, 10))
                    .join(', ')}{' '}
                  · {review.snapshot.revision.slice(0, 12)}
                </div>
                <pre className="overflow-auto whitespace-pre-wrap break-words text-sm">
                  {review.markdown}
                </pre>
                <p className="text-sm">
                  {vi
                    ? 'Chỉ duyệt thay đổi cục bộ. Không cấp quyền push, deploy hoặc truy cập từ xa.'
                    : 'Approve local changes only. No push, deployment or remote access.'}
                </p>
              </>
            ) : (
              <p>{vi ? 'Đang tải kế hoạch…' : 'Loading plan…'}</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={busy} onClick={close}>
                {vi ? 'Đóng' : 'Close'}
              </button>
              {review?.status === 'awaiting_approval' && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded-md border border-border px-3 py-1"
                    onClick={() => void decide(false)}
                  >
                    {vi ? 'Lập lại kế hoạch' : 'Re-plan'}
                  </button>
                  {review.snapshot.revision && (
                    <button
                      type="button"
                      disabled={busy}
                      className="rounded-md bg-brand px-3 py-1 text-black"
                      onClick={() => void decide(true)}
                    >
                      {vi ? 'Duyệt và triển khai' : 'Approve and implement'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
