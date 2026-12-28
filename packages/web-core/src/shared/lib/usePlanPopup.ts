import { useEffect } from 'react';
import { getPlanWorkflowMeta } from './planWorkflow';

interface Card {
  id: string;
  extension_metadata?: unknown;
  completed_at?: string | null;
}

export function reviewKey(card: Card) {
  const plan = getPlanWorkflowMeta(card.extension_metadata);
  if (
    card.completed_at ||
    plan?.status !== 'awaiting_approval' ||
    !plan.workspace ||
    !plan.execution ||
    !plan.revision
  )
    return null;
  return [
    card.id,
    plan.workspace,
    plan.execution,
    plan.version,
    plan.revision,
  ].join('/');
}

// Board and Crew can be mounted together. Only one surface presents a
// revision. Rebuild from backend state on reload, never persist approval locally.
const presented = new Set<string>();
let presenting = false;
export function usePlanPopup<T extends Card>(
  cards: T[],
  blocked: boolean,
  show: (card: T) => void
) {
  useEffect(() => {
    if (blocked) return;
    const next = cards.find((card) => {
      const key = reviewKey(card);
      return key && !presented.has(key);
    });
    if (!next) return;
    const key = reviewKey(next)!;
    let timer: number;
    function tryOpen() {
      if (presented.has(key)) return;
      if (
        presenting ||
        document.hidden ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]'
        )
      ) {
        timer = window.setTimeout(tryOpen, 750);
        return;
      }
      presenting = true;
      presented.add(key);
      show(next!);
      window.setTimeout(() => {
        presenting = false;
      }, 500);
    }
    tryOpen();
    return () => window.clearTimeout(timer);
  }, [cards, blocked, show]);
}
