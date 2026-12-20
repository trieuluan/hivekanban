import { describe, it, expect } from 'vitest';
import { transcriptPlan } from './transcriptPlan';
const crewMessage = (text: string) => transcriptPlan(text).body;
describe('Captain and Crew transcripts', () => {
  it('removes only standalone protocol delimiters', () => {
    expect(
      crewMessage(
        '<!-- hivekanban:plan -->\nNội dung\n<!-- /hivekanban:plan -->'
      )
    ).toBe('Nội dung');
    expect(crewMessage('<!-- hivekanban:plan -->')).toBe('');
  });
  it('hides plan choices while streaming and on replay outside fences', () => {
    const meta = '<!-- hivekanban:choices [{"label":"A"}] -->';
    expect(crewMessage(meta.slice(0, -4))).toBe('');
    expect(crewMessage(meta + '\n# Plan')).toBe('# Plan');
    expect(crewMessage('~~~md\n' + meta + '\n~~~')).toContain(meta);
  });
  it('preserves examples and unrelated comments', () => {
    const message =
      '~~~html\n<!-- hivekanban:plan -->\n~~~\nCú pháp <!-- hivekanban:plan -->\n<!-- note -->';
    expect(crewMessage(message)).toBe(message);
  });
});

describe('plan attachments', () => {
  const plan = [
    '<proposed_plan>',
    '# A',
    '```hive-mockup',
    '<html>abc</html>',
    '```',
    '~~~hive-notes',
    '| Token |',
    '~~~',
    'End',
    '</proposed_plan>',
  ].join('\r\n');
  it('isolates files without rewriting the source on replay', () => {
    const result = transcriptPlan(plan);
    expect(result.body).toBe('# A\r\nEnd');
    expect(result.files).toEqual([
      { name: 'mockup.html', content: '<html>abc</html>', complete: true },
      { name: 'mockup-notes.md', content: '| Token |', complete: true },
    ]);
    for (let i = 0; i < plan.length; i++) {
      const prefix = plan.slice(0, i);
      const partial = transcriptPlan(prefix);
      expect(partial.body).not.toMatch(/<html>|Token|hive-mockup|hive-notes/);
      expect(transcriptPlan(prefix + plan.slice(i))).toEqual(result);
    }
  });
  it('keeps an incomplete file unavailable until its closing fence', () => {
    const text = 'Plan\n````hive-notes\n```ts\ncode\n```\n';
    expect(transcriptPlan(text).files[0].complete).toBe(false);
    expect(transcriptPlan(text + '````').files[0]).toEqual({
      name: 'mockup-notes.md',
      complete: true,
      content: '```ts\ncode\n```',
    });
  });
  it('leaves literal examples intact', () => {
    const example = '~~~~markdown\n```hive-notes\nprivate\n```\n~~~~';
    expect(transcriptPlan(example)).toEqual({ body: example, files: [] });
  });
  it('drops only host preview metadata', () => {
    const hash = 'a'.repeat(64);
    expect(
      crewMessage(
        'Body\n<!-- hive-preview-sha256:' + hash + ':' + hash + ' -->'
      )
    ).toBe('Body');
    expect(crewMessage('<!-- some comment -->')).toBe('<!-- some comment -->');
  });
});

it('preserves ordinary whitespace and hides partial preview hashes', () => {
  expect(crewMessage('a < b  \n')).toBe('a < b  \n');
  expect(crewMessage('Plan\n<!-- hive-preview-sha256:23f')).toBe('Plan');
});
