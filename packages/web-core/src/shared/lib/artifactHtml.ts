const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

// The preview route accepts the issue root followed by the stored artifact
// path. Restrict subresources to the execution, even for nested documents.
export function artifactDocument(
  content: string,
  origin: string,
  issueId: string,
  path: string
) {
  const parts = path.split('/');
  const owner = parts[0];
  const scoped =
    uuid.test(issueId) &&
    uuid.test(owner) &&
    parts.length > 1 &&
    parts.every(
      (part) => part && part !== '.' && part !== '..' && !part.includes('\\')
    ) &&
    /^https?:$/.test(new URL(origin).protocol);
  const root = scoped
    ? new URL('/api/artifact-preview/' + issueId + '/' + owner + '/', origin)
        .href
    : '';
  const base = root
    ? '<base href="' +
      root +
      parts
        .slice(1)
        .map((part) => encodeURIComponent(part).replaceAll("'", '%27'))
        .join('/') +
      '">'
    : '';
  const policy = [
    "default-src 'none'",
    'base-uri ' + (root || "'none'"),
    "form-action 'none'",
    "script-src 'unsafe-inline' " + root,
    "style-src 'unsafe-inline' " + root,
    'img-src data: blob: ' + root,
    'media-src data: blob: ' + root,
    'font-src data: ' + root,
    "connect-src 'none'",
    "worker-src 'none'",
  ].join('; ');
  // Install restrictions before the first byte of untrusted markup. The
  // iframe must remain opaque (no allow-same-origin, popups or top navigation).
  return (
    '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><meta name="referrer" content="no-referrer">' +
    base +
    content
  );
}
