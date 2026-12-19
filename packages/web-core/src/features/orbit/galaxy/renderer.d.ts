import type { Ship } from './projects';
import type { summarize } from './projects';
export interface Engine {
  sync(
    rows: ReturnType<typeof summarize>,
    id: string,
    filter: string,
    enabled: boolean,
    ships: Ship[]
  ): void;
  current(): { id: string; accent: string; name: string } | undefined;
  sprite(i: number): HTMLCanvasElement;
  prepare(): boolean;
  paint(u: number): number;
  end(active: boolean): void;
  approach(): void;
  depart(): void;
  follow(i: number): void;
  labels(value: boolean): void;
  reset(): void;
  focus(): void;
  pause(): void;
  dispose(): void;
}
export function createGalaxy(
  root: HTMLElement,
  notify: (id: string, focus: boolean, paused: boolean) => void,
  ui: {
    module: (index: number) => void;
    dock: (open: boolean) => void;
    track: (id?: string) => void;
  }
): Engine;
