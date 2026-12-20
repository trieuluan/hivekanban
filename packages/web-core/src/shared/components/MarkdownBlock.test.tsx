import { describe, expect, it } from 'vitest';
import { createEditor, $getRoot } from 'lexical';
import { $convertFromMarkdownString } from '@lexical/markdown';
import { renderToStaticMarkup } from 'react-dom/server';
import { readOnlyCode, ReadOnlyCodeNode } from './ReadOnlyCodeNode';
import { sourcePreview } from './MarkdownBlock';
import { highlightCode } from './CodeHighlight';

function blocks(text: string) {
  const editor = createEditor({
    nodes: [ReadOnlyCodeNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(
    () => {
      $convertFromMarkdownString(text, [readOnlyCode]);
    },
    { discrete: true }
  );
  return editor.getEditorState().read(() =>
    $getRoot()
      .getChildren()
      .filter((n): n is ReadOnlyCodeNode => n instanceof ReadOnlyCodeNode)
      .map((n) => [n.__language, n.getTextContent(), n.__complete])
  );
}
describe('read-only code blocks', () => {
  it('requires a matching closing fence before rendering a diagram', () => {
    const text = '~~~Mermaid\r\nflowchart LR\r\nA-->B\r\n~~~';
    for (let i = text.indexOf('flow'); i < text.length; i++)
      expect(blocks(text.slice(0, i))[0][2]).toBe(false);
    expect(blocks(text)).toEqual([['mermaid', 'flowchart LR\nA-->B', true]]);
  });
  it('keeps blank lines, shorter fences and adjacent blocks on replay', () => {
    const text = '````md\n\n```json\n{}\n```\n\n````\n```C++\nint a;\n```';
    expect(blocks(text)).toEqual([
      ['md', '\n```json\n{}\n```\n', true],
      ['c++', 'int a;', true],
    ]);
    expect(blocks('inline ```hello```')).toEqual([]);
  });
  it('bounds tall and dense previews without splitting surrogate pairs', () => {
    expect(sourcePreview('line\n'.repeat(5000))).toBe(
      'line\n'.repeat(15) + 'line'
    );
    expect(sourcePreview('a'.repeat(4095) + '🐝')).toBe('a'.repeat(4095));
    expect(sourcePreview('a\nb')).toBe('a\nb');
  });
  it('highlights JSON as text, never treating strings as markup', () => {
    const json = '{"value":"<img src=x>"}';
    const html = renderToStaticMarkup(<>{highlightCode(json, 'json')}</>);
    expect(html).toContain('hljs-attr');
    expect(html).toContain('&lt;img');
    expect(highlightCode(json, 'unknown-language')).toBe(json);
  });
});
