import { getCurrentHostId } from '@/shared/providers/HostIdProvider';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|tiff?)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path);
}

export function isImageRead(toolName: string, action: string, path: string) {
  return (
    action === 'file_read' && (toolName === 'view_image' || isImagePath(path))
  );
}

export function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]/).some((part) => part === '..');
}

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function safeImagePath(path: string) {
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

// undefined means a regular workspace file. A malformed artifact must
// never fall through to the general file reader.
function artifactImageUrl(
  viewer: string,
  path: string
): string | null | undefined {
  const normalized = path.replaceAll('\\', '/');
  if (!/^(?:\/|[a-z]:\/)/i.test(normalized)) return undefined;
  const marker = '/artifacts/';
  // An artifact may itself live in an artifacts/ subdirectory.
  const index = normalized.indexOf(marker);
  if (index < 0) return undefined;
  const parts = normalized.slice(index + marker.length).split('/');
  if (parts.some((part) => !part || part === '.') || !isImagePath(path))
    return null;
  const [issue, owner, ...rest] = parts;
  if (uuid.test(issue) && uuid.test(owner) && issue !== owner) {
    if (!uuid.test(viewer) || !rest.length) return null;
    return (
      '/api/artifact-preview/image/' +
      [viewer, ...parts].map(encodeURIComponent).join('/')
    );
  }
  // Legacy flat and workspace/workspace artifacts stay local.
  const local = owner === viewer ? parts.slice(1) : parts;
  if (local[0] !== viewer || local.length < 2) return null;
  return '/api/artifact-preview/' + local.map(encodeURIComponent).join('/');
}

export function activityUrl(
  workspace: string,
  session: string | undefined,
  path: string,
  executionId?: string
) {
  return resolveImage(workspace, path, session, true, executionId);
}

export function workspaceFileImageUrl(
  workspaceId: string,
  path: string,
  sessionId?: string | null
): string {
  return resolveImage(workspaceId, path, sessionId, false) ?? '';
}

function resolveImage(
  workspaceId: string,
  path: string,
  sessionId: string | null | undefined,
  requireSession: boolean,
  executionId?: string
) {
  if (!workspaceId || !safeImagePath(path)) return null;
  const artifact = artifactImageUrl(workspaceId, path);
  if (
    artifact === null ||
    (artifact === undefined && requireSession && !sessionId)
  )
    return null;
  const basePath =
    artifact ??
    `/api/workspaces/${encodeURIComponent(workspaceId)}/files?path=${encodeURIComponent(path)}${
      sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ''
    }${executionId && uuid.test(executionId) ? '&execution_id=' + executionId : ''}`;
  const hostId = getCurrentHostId();
  if (!hostId) return basePath;
  return `/api/host/${hostId}${basePath.slice('/api'.length)}`;
}
