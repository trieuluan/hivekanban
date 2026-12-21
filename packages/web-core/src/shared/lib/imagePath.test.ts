import { describe, expect, it } from 'vitest';
import {
  hasParentSegment,
  isImagePath,
  isImageRead,
  workspaceFileImageUrl,
  activityUrl,
} from './imagePath';

describe('imagePath', () => {
  it('detects image extensions', () => {
    expect(isImagePath('/tmp/a.PNG')).toBe(true);
    expect(isImagePath('x/y.jpeg')).toBe(true);
    expect(isImagePath('x/y.avif')).toBe(true);
    expect(isImagePath('x/y.svg')).toBe(false);
    expect(isImagePath('x/png')).toBe(false);
  });
  it('treats view_image and Read-on-image as image reads', () => {
    expect(isImageRead('view_image', 'file_read', 'noext')).toBe(true);
    expect(isImageRead('Read', 'file_read', '/a/b.png')).toBe(true);
    expect(isImageRead('Read', 'file_read', '/a/b.ts')).toBe(false);
    expect(isImageRead('Read', 'file_edit', '/a/b.png')).toBe(false);
  });
  it('flags parent segments', () => {
    expect(hasParentSegment('a/../b.png')).toBe(true);
    expect(hasParentSegment('/tmp/a..b.png')).toBe(false);
  });
  it('keeps reused image paths distinct across turns', () => {
    const id = '540bc240-6013-4955-8960-b8b29d9a8b46';
    expect(activityUrl('w', 's', '/tmp/frame.jpg', id)).toBe(
      '/api/workspaces/w/files?path=%2Ftmp%2Fframe.jpg&session_id=s&execution_id=' +
        id
    );
    expect(activityUrl('w', 's', '/tmp/frame.jpg', 'legacy')).toBe(
      activityUrl('w', 's', '/tmp/frame.jpg')
    );
  });
  it('encodes the url', () => {
    expect(activityUrl('w', 's', '/tmp/a b.png')).toBe(
      '/api/workspaces/w/files?path=%2Ftmp%2Fa%20b.png&session_id=s'
    );
    expect(workspaceFileImageUrl('w', '.vibe-attachments/my shot.png')).toBe(
      '/api/workspaces/w/files?path=.vibe-attachments%2Fmy%20shot.png'
    );
    expect(
      workspaceFileImageUrl('w', '.vibe-attachments/my shot.png', 's')
    ).toBe(
      '/api/workspaces/w/files?path=.vibe-attachments%2Fmy%20shot.png&session_id=s'
    );
  });
});

it('uses the original issue and workspace in both chat and workbench', () => {
  const issue = '10000000-0000-4000-a000-000000000001',
    owner = '20000000-0000-4000-a000-000000000002',
    viewer = '30000000-0000-4000-a000-000000000003';
  const base = `/home/dev/artifacts/${issue}/${owner}`;
  const path = base + '/screens/artifacts/a #1.png';
  const url = `/api/artifact-preview/image/${viewer}/${issue}/${owner}/screens/artifacts/a%20%231.png`;
  expect(activityUrl(viewer, undefined, path)).toBe(url);
  expect(workspaceFileImageUrl(viewer, path)).toBe(url);
  expect(activityUrl(viewer, 'session', path.replaceAll('/', '\\'))).toBe(url);
  for (const rel of ['../a.png', './a.png', 'a.html', 'a.svg', '/a.png']) {
    expect(activityUrl(viewer, 'session', base + '/' + rel)).toBeNull();
    expect(workspaceFileImageUrl(viewer, base + '/' + rel)).toBe('');
  }
});
