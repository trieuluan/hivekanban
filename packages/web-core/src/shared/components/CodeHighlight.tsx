import { common, createLowlight } from 'lowlight';
import type { ReactNode } from 'react';

const highlighter = createLowlight(common);
type Token = ReturnType<typeof highlighter.highlight>['children'][number];

function renderToken(token: Token, index: number): ReactNode {
  if (token.type === 'text') return token.value;
  if (token.type !== 'element') return null;
  const classes = token.properties.className;
  return (
    <span
      key={index}
      className={Array.isArray(classes) ? classes.join(' ') : undefined}
    >
      {token.children.map(renderToken)}
    </span>
  );
}

export function highlightCode(source: string, language: string) {
  if (!highlighter.registered(language)) return source;
  return highlighter.highlight(language, source).children.map(renderToken);
}
