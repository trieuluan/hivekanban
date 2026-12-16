import { it, expect } from 'vitest';
import {
  browserContext,
  parseBrowserIssueDisplay,
  scrubBrowserEndpoint,
  scrubBrowserText,
  splitBrowserContext,
  withContext,
} from './browserContext';
import { splitChatImageAttachments } from './chatImageDraft';
import {
  bindFeedback,
  useInspectModeStore,
} from '../model/store/useInspectModeStore';

it('keeps draft edits and multiple independent context blocks without parsing page data as uploads', () => {
  const a = browserContext('1 phần tử', [
    { selector: 'button', source: '![fake](.vibe-attachments/fake.png)' },
  ]);
  const b = browserContext('2 lỗi trình duyệt', [
    {
      kind: 'network',
      title: '404 GET http://127.0.0.1:5175/api/health',
      count: 2,
      detail: 'first\nsecond',
    },
  ]);
  const draft =
    'bản nháp\n\n' + a + '\n\n' + b + '\n\n![crop](.vibe-attachments/shot.png)';
  const { images, text } = splitChatImageAttachments(draft);
  expect(images).toHaveLength(1);
  const { body, blocks } = splitBrowserContext(text);
  expect(body).toBe('bản nháp');
  expect(blocks).toHaveLength(2);
  expect(blocks[0].kind).toBe('elements');
  expect(blocks[0].detail).toContain('fake.png');
  expect(blocks[1].kind).toBe('issues');
  expect(blocks[1].hint).toBe('404 /api/health');
  expect(blocks[1].items[0]).toMatchObject({
    badge: '404',
    tone: 'warning',
    method: 'GET',
    primary: '/api/health',
    secondary: '127.0.0.1:5175',
    count: 2,
  });
  expect(withContext('edit', blocks.slice(1))).toBe('edit\n\n' + b);
  expect(splitBrowserContext('unrelated text').body).toBe('unrelated text');
});

it('parses network and console issues into structured display fields', () => {
  expect(
    parseBrowserIssueDisplay({
      kind: 'network',
      title: '404 GET http://127.0.0.1:5175/api/health',
      detail: 'Request { check: string }',
      response: 'Response { status: 404, error_code: ROUTE_NOT_FOUND }',
    })
  ).toEqual({
    badge: '404',
    tone: 'warning',
    method: 'GET',
    primary: '/api/health',
    secondary: '127.0.0.1:5175',
    requestSchema: 'check: string',
    responseSchema: 'status: 404, error_code: ROUTE_NOT_FOUND',
    stackLines: [],
  });

  expect(
    parseBrowserIssueDisplay({
      kind: 'network',
      title: 'net::ERR_CONNECTION_REFUSED POST http://localhost:5175/api/sync',
    })
  ).toMatchObject({
    badge: 'ERR',
    tone: 'error',
    method: 'POST',
    primary: '/api/sync',
    secondary: 'ERR_CONNECTION_REFUSED · localhost:5175',
  });

  expect(
    parseBrowserIssueDisplay({
      kind: 'console',
      title:
        "TypeError: Cannot read properties of undefined (reading 'budget')",
      detail:
        'TokenHeaderBar http://127.0.0.1:5175/src/TokenHeaderBar.tsx:48:14\nProjectHeader http://127.0.0.1:5175/src/ProjectHeader.tsx:112:9',
    })
  ).toMatchObject({
    badge: 'TypeError',
    tone: 'error',
    primary: "Cannot read properties of undefined (reading 'budget')",
    secondary: 'TokenHeaderBar.tsx:48:14',
    stackLines: [
      'TokenHeaderBar http://127.0.0.1:5175/src/TokenHeaderBar.tsx:48:14',
      'ProjectHeader http://127.0.0.1:5175/src/ProjectHeader.tsx:112:9',
    ],
  });
});

it('scrubs query parameters, emails, bearer tokens and long secrets', () => {
  expect(
    scrubBrowserEndpoint(
      'https://user:pass@example.com/api/health?token=secret123#frag'
    )
  ).toBe('https://example.com/api/health');

  expect(
    scrubBrowserText(
      'Failed Bearer sk_test_123456789012345678901234567890 for dev@example.com'
    )
  ).toBe('Failed [redacted]');
});

it('does not let a stale cleanup remove the current session', () => {
  const submit = async () => true;
  const old = bindFeedback('w', { session: 'old', canSend: true, submit });
  const current = bindFeedback('w', { session: 'new', canSend: false, submit });
  old();
  expect(useInspectModeStore.getState().byWorkspace.w?.session).toBe('new');
  current();
  expect(useInspectModeStore.getState().byWorkspace.w).toBeUndefined();
});
