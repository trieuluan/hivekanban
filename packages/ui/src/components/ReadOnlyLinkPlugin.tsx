import { useEffect } from 'react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { $isLinkNode, LinkNode } from '@lexical/link';
import { $getNodeByKey, $nodesOfType } from 'lexical';

const ARTIFACT_FILE_URL_RE =
  /^file:\/\/.*\/\.(?:hivekanban|hivedeck)\/artifacts\/([0-9a-fA-F-]{36})\/([^?#]+)(?:\?[^#]*)?(#.*)?$/;

/**
 * Rewrite local `file://.../.hivekanban/artifacts/<issueId>/<path>` links
 * into served `/api/issues/<issueId>/artifacts/file?path=...` URLs so
 * artifact links from agents are clickable in the browser.
 */
function rewriteArtifactFileHref(trimmed: string): string | undefined {
  const match = ARTIFACT_FILE_URL_RE.exec(trimmed);
  if (!match) return undefined;
  const [, issueId, rawPath, fragment = ''] = match;
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    // Keep rawPath if percent-encoding is malformed
  }
  return `/api/issues/${issueId}/artifacts/file?path=${encodeURIComponent(decodedPath)}${fragment}`;
}

/**
 * Sanitize href to block dangerous protocols.
 * Returns undefined if the href is blocked.
 */
export function sanitizeHref(href?: string): string | undefined {
  if (typeof href !== 'string') return undefined;
  const trimmed = href.trim();
  // Block dangerous protocols
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return undefined;
  // Rewrite local HiveKanban artifact file:// URLs to API file routes
  const rewrittenArtifact = rewriteArtifactFileHref(trimmed);
  if (rewrittenArtifact) return rewrittenArtifact;
  // Allow anchors and common relative forms (disabled unless they are app routes)
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('/')
  )
    return trimmed;
  // Allow https and local loopback http (HiveKanban / local dev previews)
  if (
    /^https:\/\//i.test(trimmed) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(trimmed)
  )
    return trimmed;
  // Block everything else by default
  return undefined;
}

/**
 * Check if href is safe and meaningful to open in a new tab.
 */
export function isClickableHref(href?: string): boolean {
  if (!href) return false;
  return (
    /^https:\/\//i.test(href) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(href) ||
    /^\/(api|projects|workspaces|artifacts)(\/|$|\?)/.test(href)
  );
}

export interface ArtifactLinkInfo {
  issueId: string;
  path: string;
  lineStart?: number;
  lineEnd?: number;
  href: string;
}

export interface WorkspaceFileLinkInfo {
  path: string;
  lineStart?: number;
  lineEnd?: number;
  href: string;
}

function parseLineFragment(fragment?: string): {
  lineStart?: number;
  lineEnd?: number;
} {
  if (!fragment) return {};
  const match = /^#?L?(\d+)(?:-L?(\d+))?/i.exec(fragment.trim());
  if (!match) return {};
  const lineStart = Number.parseInt(match[1], 10);
  const lineEnd = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return {
    lineStart: Number.isFinite(lineStart) ? lineStart : undefined,
    lineEnd:
      lineEnd !== undefined && Number.isFinite(lineEnd) ? lineEnd : undefined,
  };
}

const API_ARTIFACT_FILE_RE =
  /^\/api\/issues\/([0-9a-fA-F-]{36})\/artifacts\/file\?([^#]+)(#.*)?$/;

export function parseArtifactHref(href?: string): ArtifactLinkInfo | undefined {
  if (!href) return undefined;
  const match = API_ARTIFACT_FILE_RE.exec(href);
  if (!match) return undefined;
  const [, issueId, query, fragment] = match;
  const path = new URLSearchParams(query).get('path');
  if (!path) return undefined;
  const { lineStart, lineEnd } = parseLineFragment(fragment);
  return {
    issueId,
    path,
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
    href,
  };
}

// Only embed local artifact files. Ordinary links keep their existing behavior.
export function parseArtifactImage(src: string) {
  const artifact = parseArtifactHref(sanitizeHref(src));
  if (!artifact) return;
  const parts = artifact.path.split('/');
  const fileName = parts.at(-1);
  if (
    !fileName ||
    !/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(fileName) ||
    parts.some((part) => !part || part === '.' || part === '..') ||
    artifact.path.includes('\\')
  )
    return;
  return { imageUrl: artifact.href, fileName };
}

const WORKSPACE_FILE_URL_RE = /^file:\/\/([^?#]+)(?:\?[^#]*)?(#.*)?$/i;

export function parseWorkspaceFileHref(
  href?: string
): WorkspaceFileLinkInfo | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (ARTIFACT_FILE_URL_RE.test(trimmed)) return undefined;
  const match = WORKSPACE_FILE_URL_RE.exec(trimmed);
  if (!match) return undefined;
  const [, rawPath, fragment] = match;
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    // Keep rawPath if percent-encoding is malformed
  }
  if (
    !decodedPath ||
    decodedPath.includes('\0') ||
    decodedPath.split(/[\\/]/).some((seg) => seg === '..')
  ) {
    return undefined;
  }

  let { lineStart, lineEnd } = parseLineFragment(fragment);
  const lineSuffixMatch = /:(\d+)(?:-(\d+))?$/.exec(decodedPath);
  if (lineSuffixMatch && lineStart === undefined) {
    lineStart = Number.parseInt(lineSuffixMatch[1], 10);
    lineEnd = lineSuffixMatch[2]
      ? Number.parseInt(lineSuffixMatch[2], 10)
      : undefined;
    decodedPath = decodedPath.slice(0, lineSuffixMatch.index);
  }

  return {
    path: decodedPath,
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
    href: trimmed,
  };
}

function applyReadOnlyLinkPolicy(
  dom: HTMLAnchorElement,
  rawUrl?: string,
  onOpenArtifact?: (info: ArtifactLinkInfo) => void,
  onOpenWorkspaceFile?: (info: WorkspaceFileLinkInfo) => void
) {
  const href = rawUrl ?? dom.getAttribute('href') ?? undefined;
  const safeHref = sanitizeHref(href);

  if (!safeHref) {
    const workspaceFileInfo = onOpenWorkspaceFile
      ? parseWorkspaceFileHref(href)
      : undefined;
    if (workspaceFileInfo && onOpenWorkspaceFile) {
      dom.setAttribute('href', workspaceFileInfo.href);
      dom.style.cursor = 'pointer';
      dom.style.pointerEvents = 'auto';
      dom.removeAttribute('aria-disabled');
      dom.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenWorkspaceFile(workspaceFileInfo);
      };
      return;
    }

    dom.removeAttribute('href');
    dom.style.cursor = 'not-allowed';
    dom.style.pointerEvents = 'none';
    dom.onclick = null;
    return;
  }

  if (isClickableHref(safeHref)) {
    const artifactInfo = onOpenArtifact
      ? parseArtifactHref(safeHref)
      : undefined;
    dom.setAttribute('href', safeHref);
    dom.setAttribute('target', '_blank');
    dom.setAttribute('rel', 'noopener noreferrer');
    dom.style.cursor = 'pointer';
    dom.style.pointerEvents = 'auto';
    dom.removeAttribute('aria-disabled');
    dom.onclick = (e) => {
      e.stopPropagation();
      if (artifactInfo && onOpenArtifact) {
        e.preventDefault();
        onOpenArtifact(artifactInfo);
      }
    };
  } else {
    dom.removeAttribute('href');
    dom.style.cursor = 'not-allowed';
    dom.style.pointerEvents = 'none';
    dom.setAttribute('role', 'link');
    dom.setAttribute('aria-disabled', 'true');
    dom.title = href ?? '';
    dom.onclick = null;
  }
}

/**
 * Plugin that handles link sanitization and security attributes in read-only mode.
 * - Blocks dangerous protocols (javascript:, vbscript:, data:)
 * - HTTPS, local loopback HTTP, and app/artifact routes: clickable with target="_blank"
 * - Artifact links open inside HiveKanban workbench/lightbox when `onOpenArtifact` is provided
 * - Workspace file:// links open inside HiveKanban workbench when `onOpenWorkspaceFile` is provided
 * - Other internal/relative links (./, ../, #): rendered but not clickable
 */
export function ReadOnlyLinkPlugin({
  onOpenArtifact,
  onOpenWorkspaceFile,
}: {
  onOpenArtifact?: (info: ArtifactLinkInfo) => void;
  onOpenWorkspaceFile?: (info: WorkspaceFileLinkInfo) => void;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    // Register a mutation listener to modify link DOM elements
    const unregister = editor.registerMutationListener(
      LinkNode,
      (mutations) => {
        editor.getEditorState().read(() => {
          for (const [nodeKey, mutation] of mutations) {
            if (mutation === 'destroyed') continue;

            const dom = editor.getElementByKey(nodeKey);
            if (!dom || !(dom instanceof HTMLAnchorElement)) continue;
            const node = $getNodeByKey(nodeKey);
            const rawUrl = $isLinkNode(node) ? node.getURL() : undefined;
            applyReadOnlyLinkPolicy(
              dom,
              rawUrl,
              onOpenArtifact,
              onOpenWorkspaceFile
            );
          }
        });
      }
    );

    // Also handle existing links on mount using LinkNode.getURL() (before Lexical's about:blank DOM sanitization)
    editor.getEditorState().read(() => {
      for (const node of $nodesOfType(LinkNode)) {
        const dom = editor.getElementByKey(node.getKey());
        if (dom instanceof HTMLAnchorElement) {
          applyReadOnlyLinkPolicy(
            dom,
            node.getURL(),
            onOpenArtifact,
            onOpenWorkspaceFile
          );
        }
      }
    });

    return unregister;
  }, [editor, onOpenArtifact, onOpenWorkspaceFile]);

  return null;
}
