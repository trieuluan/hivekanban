export type PlanWorkflowStatus = 'planning' | 'awaiting_approval' | 'approved';

export interface PlanWorkflowMeta {
  enabled: boolean;
  status: PlanWorkflowStatus;
  plan_path?: string;
  approved_at?: string;
  revision?: string;
  workspace?: string;
}

const VALID_STATUSES = new Set<PlanWorkflowStatus>([
  'planning',
  'awaiting_approval',
  'approved',
]);

/**
 * Safely parses `extension_metadata.plan_workflow` from an issue record.
 * Returns null unless `enabled === true`.
 */
export function getPlanWorkflowMeta(
  extensionMetadata: unknown
): PlanWorkflowMeta | null {
  if (!extensionMetadata || typeof extensionMetadata !== 'object') {
    return null;
  }
  const raw = (extensionMetadata as { plan_workflow?: unknown }).plan_workflow;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.enabled !== true) {
    return null;
  }
  const rawStatus = obj.status;
  const status: PlanWorkflowStatus =
    typeof rawStatus === 'string' &&
    VALID_STATUSES.has(rawStatus as PlanWorkflowStatus)
      ? (rawStatus as PlanWorkflowStatus)
      : 'planning';

  const snapshot = obj.snapshot as Record<string, unknown> | null;
  return {
    enabled: true,
    ...(typeof snapshot?.revision === 'string' &&
    typeof snapshot.workspace === 'string'
      ? { revision: snapshot.revision, workspace: snapshot.workspace }
      : {}),
    status,
    plan_path: typeof obj.plan_path === 'string' ? obj.plan_path : undefined,
    approved_at:
      typeof obj.approved_at === 'string' ? obj.approved_at : undefined,
  };
}

export function isPlanArtifactPath(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? path;
  return /(^|\/)(plan|.*-plan)\.md$/i.test(clean);
}

export function isHivekanbanArtifactFilePath(path: string): boolean {
  const clean = (path.split(/[?#]/)[0] ?? path).replace(/\\/g, '/');
  return (
    isPlanArtifactPath(clean) ||
    /(^|\/)\.(?:hivekanban|hivedeck)[^/]*\/artifacts\//i.test(clean) ||
    /\$(?:HIVEKANBAN|HIVEDECK)_ARTIFACTS_DIR\b/.test(clean) ||
    /(^|\/)mockup(?:-[^/]*)?\.(?:html?|png|jpe?g|webp|svg)$/i.test(clean)
  );
}

const ARTIFACT_DIR_CMD_RE =
  /(?:\$(?:\{?(?:HIVEKANBAN|HIVEDECK)_ARTIFACTS_DIR\}?)|(?:^|[/\\'"`\s])\.(?:hivekanban|hivedeck)[^/\\'"`\s]*[/\\]artifacts[/\\])/i;
const PLAN_FILENAME_CMD_RE =
  /(?:^|[/\\'"`\s])(?:plan|[^/\\'"`\s]+-plan)\.md(?=$|[\s'"`>;|&)])/i;
const WRITE_VERB_CMD_RE =
  /(?:>|>>|\btee\b|\bcp\b|\bmv\b|\binstall\b|cat\s*<<)/i;
const MOCKUP_FILENAME_CMD_RE =
  /(?:^|[/\\'"`\s])mockup(?:-[^/\\'"`\s]*)?\.(?:html?|png|jpe?g|webp|svg)(?=$|[\s'"`>;|&)])/i;

/**
 * Returns true when a shell command writes a `plan.md` / `*-plan.md` artifact
 * (e.g. `cat <<'EOF' > $HIVEKANBAN_ARTIFACTS_DIR/plan.md`).
 */
export function isPlanArtifactWriteCommand(command: string): boolean {
  if (!command.trim()) return false;
  return (
    PLAN_FILENAME_CMD_RE.test(command) &&
    (ARTIFACT_DIR_CMD_RE.test(command) || WRITE_VERB_CMD_RE.test(command))
  );
}

/**
 * Returns true when a shell command operates solely on HiveKanban artifacts
 * (`$HIVEKANBAN_ARTIFACTS_DIR`, `.hivekanban/artifacts/`, `plan.md`, `mockup.html`)
 * rather than modifying project source files.
 */
export function isHivekanbanArtifactCommand(command: string): boolean {
  if (!command.trim()) return false;
  return (
    isPlanArtifactWriteCommand(command) ||
    ARTIFACT_DIR_CMD_RE.test(command) ||
    MOCKUP_FILENAME_CMD_RE.test(command)
  );
}

const OPTION_LINE_RE =
  /^(?:#{1,4}\s+|[-*]\s+(?:\*\*|__)?|\d+\.\s+(?:\*\*|__)?)(?:(?:Phương án|Phuong an|Option|Approach)\s+([A-Z0-9]{1,3}))\b/gim;

/**
 * Extracts explicit option labels (e.g. "Phương án A", "Phương án B", "Option 1")
 * from plan Markdown headings or bold list leads for 1-click owner selection chips.
 */
export function extractPlanOptionChips(markdown: string): string[] {
  if (!markdown.trim()) return [];
  const seen = new Set<string>();
  const chips: string[] = [];
  for (const match of markdown.matchAll(OPTION_LINE_RE)) {
    const rawLine = match[0]
      .replace(/^(?:#{1,4}\s+|[-*]\s+|\d+\.\s+)/, '')
      .replace(/[*_`]+/g, '')
      .trim();
    if (!rawLine) continue;
    const normalizedKey = rawLine.toLowerCase();
    if (seen.has(normalizedKey)) continue;
    seen.add(normalizedKey);
    chips.push(rawLine);
    if (chips.length >= 4) break;
  }
  return chips;
}
