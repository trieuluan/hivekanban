import { describe, expect, it } from 'vitest';
import { artifactDocument } from './artifactHtml';

const issue = 'f899c71c-f5e3-47a4-bf98-ad7ea133a5ed';
const run = '44ba01c4-6672-41bc-8e59-91923e71953a';
const origin = 'http://localhost:3001';
const markup =
  '<link rel="stylesheet" href="styles.css"><script src="mock.js"></script><img src="a.png">';
describe('artifactDocument', () => {
  it('scopes nested assets to the execution and preserves interactive markup', () => {
    const html = artifactDocument(
      markup,
      origin,
      issue,
      run + '/v 1/#demo.html'
    );
    const root = origin + '/api/artifact-preview/' + issue + '/' + run + '/';
    expect(html).toContain('<base href="' + root + 'v%201/%23demo.html">');
    expect(html).toContain("script-src 'unsafe-inline' " + root);
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html.endsWith(markup)).toBe(true);
  });
  it.each([
    'mockup.html',
    run + '/../other.html',
    run + '/x\\y.html',
    run + '//mockup.html',
    '" onclick="x/mockup.html',
  ])('omits network sources for inline or invalid paths %s', (path) => {
    const html = artifactDocument(markup, origin, issue, path);
    expect(html).not.toContain(origin);
    expect(html).toContain("base-uri 'none'");
  });
});
