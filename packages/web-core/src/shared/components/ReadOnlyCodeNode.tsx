import { DecoratorNode, type NodeKey } from 'lexical';
import type { MultilineElementTransformer } from '@lexical/markdown';
import { getResolvedTheme, useTheme } from '@/shared/hooks/useTheme';
import { MarkdownBlock } from './MarkdownBlock';

function ChatCode({
  source,
  language,
  complete,
}: {
  source: string;
  language: string;
  complete: boolean;
}) {
  const { theme } = useTheme();
  return (
    <MarkdownBlock
      source={source}
      language={language}
      complete={complete}
      theme={getResolvedTheme(theme)}
    />
  );
}

// Lexical owns the host element, React owns its children. No manual DOM
// listeners or portal cleanup when virtualized messages are recycled.
export class ReadOnlyCodeNode extends DecoratorNode<React.ReactElement> {
  static getType() {
    return 'read-only-code';
  }
  static clone(node: ReadOnlyCodeNode) {
    return new ReadOnlyCodeNode(
      node.__source,
      node.__language,
      node.__complete,
      node.__key
    );
  }
  constructor(
    public __source = '',
    public __language = '',
    public __complete = false,
    key?: NodeKey
  ) {
    super(key);
  }
  createDOM() {
    return document.createElement('div');
  }
  updateDOM() {
    return false;
  }
  isInline() {
    return false;
  }
  getTextContent() {
    return this.__source;
  }
  decorate() {
    return (
      <ChatCode
        source={this.__source}
        language={this.__language}
        complete={this.__complete}
      />
    );
  }
}

export const readOnlyCode: MultilineElementTransformer = {
  type: 'multiline-element',
  dependencies: [ReadOnlyCodeNode],
  regExpStart: /^[ \t]*(`{3,}|~{3,})[ \t]*([\w.+#-]*)[^`]*$/,
  handleImportAfterStartMatch({ lines, startLineIndex, startMatch, rootNode }) {
    const [, fence, language] = startMatch;
    let end = startLineIndex + 1;
    for (; end < lines.length; end++) {
      const close = lines[end].trim();
      if (close.startsWith(fence) && /^(`+|~+)$/.test(close)) break;
    }
    const source = lines
      .slice(startLineIndex + 1, end)
      .join('\n')
      .replace(/\r$/gm, '');
    rootNode.append(
      new ReadOnlyCodeNode(source, language.toLowerCase(), end < lines.length)
    );
    return [true, Math.min(end, lines.length - 1)];
  },
  replace: () => false,
};
