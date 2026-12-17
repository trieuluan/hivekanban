import { useLayoutEffect, useRef } from 'react';
import { useOutgoingMessage } from '../model/contexts/EntriesContext';

// Outside the virtualized history so optimistic rows never enter model
// context or invalidate the timeline's row measurements.
export function OutgoingMessage({
  sessionId,
  scroll,
}: {
  sessionId?: string;
  scroll: (behavior?: 'auto' | 'smooth') => void;
}) {
  const outgoing = useOutgoingMessage();
  const pendingMessage =
    outgoing && outgoing.session === sessionId ? outgoing : null;
  const pendingId = pendingMessage?.id;
  const scrollPending = useRef(scroll);
  scrollPending.current = scroll;
  useLayoutEffect(() => {
    if (pendingId) scrollPending.current('auto');
  }, [pendingId]);

  return pendingMessage ? (
    <div
      role="status"
      data-outgoing-message
      className="my-base flex justify-end px-double"
    >
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl border border-brand/30 bg-brand/10 px-base py-half text-normal">
        {pendingMessage.text}
        <span aria-hidden className="ml-1 text-low">
          {pendingMessage.process ? '✓' : '…'}
        </span>
      </div>
    </div>
  ) : null;
}
