import {
  isValidElement,
  memo,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { CheckIcon, CopyIcon } from '@phosphor-icons/react';
import { writeClipboardViaBridge } from '@/shared/lib/clipboard';
import { MermaidDiagram } from './MermaidDiagram';
import './markdown-block.css';

type Theme = 'dark' | 'light';
interface BlockProps {
  source: string;
  language: string;
  theme: Theme;
  complete?: boolean;
}

// Keep the original string for copying. Only tokenize what the reader can see.
export function sourcePreview(source: string) {
  const head = source.slice(0, 4096);
  let pos = 0;
  for (let line = 0; line < 16; line++) {
    const next = head.indexOf('\n', pos);
    if (next < 0)
      return source.length > head.length
        ? head.replace(/[\uD800-\uDBFF]$/, '')
        : source;
    pos = next + 1;
  }
  return head.slice(0, pos - 1);
}

function Syntax({ source, language }: { source: string; language: string }) {
  const [tokens, setTokens] = useState<ReactNode>(null);
  useEffect(() => {
    if (!language || language === 'mermaid' || source.length > 65536) return;
    let active = true;
    void import('./CodeHighlight')
      .then(({ highlightCode }) => {
        if (active) setTokens(highlightCode(source, language));
      })
      .catch(() => {
        /* Plain text remains available offline. */
      });
    return () => {
      active = false;
    };
  }, [source, language]);
  return <>{tokens ?? source}</>;
}

export const MarkdownBlock = memo(function MarkdownBlock({
  source,
  language,
  theme,
  complete = true,
}: BlockProps) {
  const { t } = useTranslation('common');
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [raw, setRaw] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  useEffect(() => {
    if (status === 'idle') return;
    const timer = setTimeout(() => setStatus('idle'), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => {
    if (!complete || visible || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    // A fast scroll or an active stream may recycle this node before paint.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries.some((entry) => entry.isIntersecting)) {
        if (language === 'mermaid')
          timer = setTimeout(() => setVisible(true), 100);
        else setVisible(true);
      }
    });
    observer.observe(ref.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [complete, visible, language]);
  const diagram = language === 'mermaid' && complete;
  const preview = sourcePreview(source);
  const shown = expanded ? source : preview;
  const copyLabel = t(`chatCode.${status}`);
  return (
    <div
      ref={ref}
      data-md-block={language}
      data-theme={theme}
      className="my-3 min-w-0 max-w-full overflow-hidden rounded-lg border border-current/15 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-current/10 bg-current/5 px-3 py-1">
        <span className="mr-auto truncate font-mono">{language || 'text'}</span>
        {diagram && (
          <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            {raw ? t('chatCode.diagram') : t('chatCode.source')}
          </button>
        )}
        {complete && (
          <button
            type="button"
            className="inline-flex items-center gap-1"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={async () => {
              try {
                setStatus(
                  (await writeClipboardViaBridge(source)) ? 'copied' : 'error'
                );
              } catch {
                setStatus('error');
              }
            }}
          >
            {status === 'copied' ? (
              <CheckIcon size={15} />
            ) : (
              <CopyIcon size={15} />
            )}
            {status === 'idle' ? 'Copy' : copyLabel}
          </button>
        )}
      </div>
      {diagram && !raw ? (
        visible ? (
          <MermaidDiagram key={source} chart={source} theme={theme} />
        ) : (
          <div className="min-h-24" />
        )
      ) : (
        <>
          <pre className="m-0 max-w-full overflow-x-auto whitespace-pre p-3 font-ibm-plex-mono text-xs leading-5">
            <code>
              {visible && complete ? (
                <Syntax key={shown} source={shown} language={language} />
              ) : (
                shown
              )}
            </code>
          </pre>
          {preview !== source && (
            <button
              type="button"
              className="w-full border-t border-current/10 py-2"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {t(
                expanded
                  ? 'tasks:conversation.showLess'
                  : 'tasks:conversation.showMore'
              )}
            </button>
          )}
        </>
      )}
    </div>
  );
});

// Both react-markdown views pass the unmodified code child to the pre renderer.
export function MarkdownPre({
  children,
  theme,
}: {
  children?: ReactNode;
  theme: Theme;
}) {
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(children) ||
    typeof children.props.children !== 'string'
  )
    return <pre>{children}</pre>;
  const language =
    /\blanguage-([^\s]+)/
      .exec(children.props.className ?? '')?.[1]
      .toLowerCase() ?? '';
  const source = children.props.children.replace(/\n$/, '');
  return (
    <MarkdownBlock
      key={language + source}
      source={source}
      language={language}
      theme={theme}
    />
  );
}
