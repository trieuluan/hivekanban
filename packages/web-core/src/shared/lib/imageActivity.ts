import type { NormalizedEntry } from 'shared/types';
import {
  hasParentSegment,
  isImagePath,
  isImageRead,
  workspaceImageUrl,
} from './imagePath';

type Tool = Extract<NormalizedEntry['entry_type'], { type: 'tool_use' }>;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function unavailableImage(entry: NormalizedEntry) {
  const meta = (entry as NormalizedEntry & { metadata?: unknown }).metadata;
  return record(meta) && meta.image_unavailable === true;
}

export function imageDelivery(entry: NormalizedEntry) {
  const meta = (entry as NormalizedEntry & { metadata?: unknown }).metadata;
  if (
    !record(meta) ||
    typeof meta.ok !== 'boolean' ||
    !record(meta.image_delivery)
  )
    return null;
  const { transport, native, links } = meta.image_delivery;
  if (
    (transport !== 'claude_stdin' && transport !== 'codex_turn') ||
    typeof native !== 'number' ||
    !Number.isSafeInteger(native) ||
    native < 0 ||
    typeof links !== 'number' ||
    !Number.isSafeInteger(links) ||
    links < 0 ||
    !(native || links)
  )
    return null;
  return {
    cli: transport === 'claude_stdin' ? 'Claude Code' : 'Codex',
    native,
    links,
    ok: meta.ok,
  };
}

function safe(path: string) {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !hasParentSegment(path) &&
    !/^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(
      path.replace(/^[A-Za-z]:[\\/]/, '')
    ) &&
    !Array.from(path).some((c) => c.charCodeAt(0) < 32)
  );
}

export function activityUrl(
  workspace: string,
  session: string | undefined,
  path: string
) {
  if (!workspace || !safe(path)) return null;
  const normalized = path.replaceAll('\\', '/');
  const marker = '/artifacts/';
  const index = normalized.lastIndexOf(marker);
  if (index >= 0 && /^(?:\/|[a-z]:\/)/i.test(normalized)) {
    const parts = normalized.slice(index + marker.length).split('/');
    const [id, ...rest] = parts.slice(parts[1] === workspace ? 1 : 0);
    if (id !== workspace || !rest.length || rest.some((p) => !p || p === '.'))
      return null;
    return (
      '/api/artifact-preview/' + [id, ...rest].map(encodeURIComponent).join('/')
    );
  }
  return session ? workspaceImageUrl(workspace, session, path) : null;
}

// Only inspect known tool result fields. Inputs can name a file even when
// nothing was written. MCP can wrap its JSON in a list of text blocks.
function outputPaths(value: unknown) {
  const paths = new Set<string>();
  let budget = 96;
  function visit(node: unknown, depth: number) {
    if (depth > 7 || --budget < 0 || paths.size >= 8) return;
    if (typeof node === 'string') {
      if (node.length > 65536) return;
      const text = node.trim();
      if (text.startsWith('{') || text.startsWith('[')) {
        try {
          visit(JSON.parse(text), depth + 1);
        } catch {
          return;
        }
      } else if (isImagePath(text) && safe(text)) paths.add(text);
    } else if (Array.isArray(node)) {
      for (const child of node.slice(0, 24)) visit(child, depth + 1);
    } else if (record(node)) {
      for (const key of [
        'path',
        'image_path',
        'imagePath',
        'output_path',
        'savedPath',
        'screenshots',
        'cases',
        'png',
        'structuredContent',
        'content',
        'text',
        'result',
      ]) {
        if (key in node) visit(node[key], depth + 1);
      }
    }
  }
  visit(value, 0);
  return Array.from(paths);
}

export function imageActivity(tool: Tool) {
  if (tool.status.status !== 'success') return null;
  const action = tool.action_type;
  if (
    action.action === 'file_read' &&
    isImageRead(tool.tool_name, action.action, action.path)
  )
    return { kind: 'read' as const, paths: [action.path] };
  if (
    action.action === 'file_edit' &&
    isImagePath(action.path) &&
    action.changes.at(-1)?.action === 'write'
  )
    return { kind: 'write' as const, paths: [action.path] };
  if (action.action !== 'tool' || !action.result) return null;
  const name = action.tool_name.toLowerCase();
  const kind =
    /(?:^|[:._/])(?:preview_(?:screenshot|qa)|browser_take_screenshot|take_screenshot|screenshot)$/.test(
      name
    )
      ? 'screenshot'
      : /(?:^|[:._/])(?:generate_image|image_generation|imagegen)$/.test(name)
        ? 'generated'
        : null;
  if (!kind) return null;
  const paths = outputPaths(action.result.value);
  return paths.length ? ({ kind, paths } as const) : null;
}
