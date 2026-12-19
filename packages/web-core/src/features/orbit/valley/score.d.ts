export function createScore(): {
  score: (on: boolean) => boolean;
  cue: (kind: string) => void;
  destroy: () => void;
};
