import type { Controls } from './MissionHud';
import type { Actor } from '../activity';
import { canReview } from './studio';
export const needsReview = (a: Actor) =>
  !a.captain &&
  a.state !== 'closed' &&
  (a.task?.pending ||
    (a.signalsReady &&
      a.decisionTarget !== false &&
      (canReview(a) || a.state === 'waiting' || a.state === 'review')));
export function collection<
  Artifact extends { path: string; created_at: string },
>(records: Controls['records'], data: Record<string, Artifact[]>) {
  return (records ?? [])
    .flatMap(({ issue, done, members }) =>
      (data[issue.id] ?? []).map((file) => {
        const member = members.find((m) => file.path.startsWith(m.id + '/'));
        return {
          issue,
          file,
          member,
          delivered: done === true && !!member?.finished,
        };
      })
    )
    .sort((a, b) => b.file.created_at.localeCompare(a.file.created_at));
}
