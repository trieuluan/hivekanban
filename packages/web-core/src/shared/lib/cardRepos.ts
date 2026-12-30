/** A card's repo choice, stored in `extension_metadata.repos`. */
export type CardRepo = {
  repo_id: string;
  /** Empty = the project's default branch. */
  target_branch: string;
};

/** `null` = never chosen (primary repo); `[]` = deliberately none. */
export function readCardRepos(metadata: unknown): CardRepo[] | null {
  const repos = (metadata as { repos?: unknown } | null | undefined)?.repos;
  return Array.isArray(repos) ? (repos as CardRepo[]) : null;
}

/** `linkedIds` is primary first. */
export function cardSelection(
  card: CardRepo[] | null,
  linkedIds: string[]
): CardRepo[] {
  if (card) return card;
  return linkedIds.slice(0, 1).map((repo_id) => ({
    repo_id,
    target_branch: '',
  }));
}

export function cardRepoProblem(
  card: CardRepo[] | null,
  linkedIds: string[]
): 'empty' | 'removed' | null {
  if (!card) return null;
  if (card.length === 0) return 'empty';
  return card.some((r) => !linkedIds.includes(r.repo_id)) ? 'removed' : null;
}
