import { Component, createRef, type ReactNode } from 'react';
import { changedColumns, flipDelta, type Column } from '../model/cardLayout';

type Props = {
  children: ReactNode;
  className: string;
  columns: Column[];
  disabled: boolean;
};

type Position = {
  column: string;
  index: number;
  rect: DOMRect;
  card: HTMLElement;
};
type Snapshot = { ids: string[]; positions: Map<string, Position> } | null;
const timing = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };

function measure(
  board: HTMLElement,
  ids: string[],
  ghosts: Map<string, HTMLElement>
) {
  const positions = new Map<string, Position>();
  const bounds = board.getBoundingClientRect();
  for (const port of board.querySelectorAll<HTMLElement>(
    '[data-kanban-column]'
  )) {
    const column = port.dataset.kanbanColumn!;
    if (!ids.includes(column)) continue;
    const clip = port.getBoundingClientRect();
    if (clip.right <= bounds.left || clip.left >= bounds.right) continue;
    const cards = port.querySelectorAll<HTMLElement>(
      '[data-dnd-card-issue-id]'
    );
    cards.forEach((card, index) => {
      const id = card.dataset.dndCardIssueId!;
      const rect = (ghosts.get(id) ?? card).getBoundingClientRect();
      if (rect.bottom > clip.top && rect.top < clip.bottom)
        positions.set(id, { column, index, rect, card });
    });
  }
  return positions;
}

// React's pre-mutation snapshot pairs both reads in one commit. Scroll and
// async height changes between commits never become part of the FLIP delta.
export class FlipBoard extends Component<Props, object, Snapshot> {
  private board = createRef<HTMLDivElement>();
  private ghosts = new Map<string, HTMLElement>();
  private running = new Set<Animation>();

  private stop = () => {
    for (const animation of this.running) animation.cancel();
    this.running.clear();
    this.ghosts.forEach((node) => node.remove());
    this.ghosts.clear();
  };

  componentWillUnmount() {
    this.stop();
  }

  getSnapshotBeforeUpdate(prev: Props): Snapshot {
    if (prev.disabled || this.props.disabled || !this.board.current)
      return null;
    const ids = changedColumns(prev.columns, this.props.columns);
    if (
      !ids.length ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return null;
    return { ids, positions: measure(this.board.current, ids, this.ghosts) };
  }

  componentDidUpdate(prev: Props, _state: object, snapshot: Snapshot) {
    if (!snapshot || !this.board.current) {
      if (
        this.props.disabled ||
        changedColumns(prev.columns, this.props.columns).length
      )
        this.stop();
      return;
    }
    this.stop();
    const next = measure(this.board.current, snapshot.ids, this.ghosts);
    for (const [id, { card, column, index, rect }] of next) {
      const old = snapshot.positions.get(id);
      if (
        !old ||
        (old.column === column && old.index === index) ||
        !card.animate
      )
        continue;
      const delta = flipDelta(old.rect, rect);
      if (!delta) continue;
      let target = card;
      if (old.column !== column) {
        // A real card is clipped by its column. Fly an inert copy above both.
        target = card.cloneNode(true) as HTMLElement;
        for (const node of [target, ...target.querySelectorAll('*')]) {
          for (const name of node.getAttributeNames()) {
            if (
              name === 'id' ||
              name.startsWith('data-dnd-') ||
              name.startsWith('data-drop-') ||
              name === 'data-kanban-issue-node'
            )
              node.removeAttribute(name);
          }
        }
        target.inert = true;
        target.setAttribute('aria-hidden', 'true');
        Object.assign(target.style, {
          position: 'fixed',
          pointerEvents: 'none',
          zIndex: '30',
          left: rect.left + 'px',
          top: rect.top + 'px',
          width: rect.width + 'px',
          height: rect.height + 'px',
        });
        this.board.current.appendChild(target);
        this.ghosts.set(id, target);
        this.play(card, [{ opacity: 0 }, { opacity: 0 }]);
      }
      this.play(
        target,
        [
          { transform: `translate(${delta.x}px, ${delta.y}px)` },
          { transform: 'translate(0, 0)' },
        ],
        () => {
          if (this.ghosts.get(id) === target) {
            target.remove();
            this.ghosts.delete(id);
          }
        }
      );
    }
  }

  private play(target: HTMLElement, frames: Keyframe[], finish?: () => void) {
    const animation = target.animate(frames, timing);
    this.running.add(animation);
    animation.onfinish = animation.oncancel = () => {
      this.running.delete(animation);
      finish?.();
    };
  }

  render() {
    return (
      <div
        ref={this.board}
        className={this.props.className}
        onScrollCapture={this.stop}
      >
        {this.props.children}
      </div>
    );
  }
}
