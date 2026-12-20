import {
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { FileHtmlIcon, FileTextIcon } from '@phosphor-icons/react';
import { ChatAssistantMessage } from '@vibe/ui/components/ChatAssistantMessage';
import { transcriptPlan, type TranscriptFile } from './transcriptPlan';

const Preview = lazy(async () => ({
  default: (await import('@/shared/components/IssueArtifacts'))
    .ArtifactLightbox,
}));

function TranscriptFiles({ files }: { files: TranscriptFile[] }) {
  const trigger = useRef<HTMLElement | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  const file = index === null ? undefined : files[index];
  const { name, content, complete } = file ?? {};
  const selected = useMemo(
    () =>
      complete && name && content !== undefined
        ? {
            name,
            path: name,
            size: new Blob([content]).size,
            mime: name.endsWith('.html') ? 'text/html' : 'text/markdown',
            execution_id: '',
            created_at: '',
          }
        : null,
    [complete, name, content]
  );
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map(({ name, complete }, i) => {
        const Icon = name.endsWith('.html') ? FileHtmlIcon : FileTextIcon;
        return (
          <button
            key={name + i}
            type="button"
            disabled={!complete}
            aria-busy={!complete}
            className="inline-flex max-w-full items-center gap-2 rounded-md border border-border bg-secondary px-3 py-2 text-sm text-normal hover:text-brand disabled:opacity-60"
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setIndex(i);
            }}
          >
            <Icon size={18} aria-hidden="true" />
            {name}
            {!complete && '…'}
          </button>
        );
      })}
      {selected && file && (
        <Suspense fallback="…">
          <Preview
            inlineText={file.content}
            selected={selected}
            setSelected={() => setIndex(null)}
            navigableFiles={[selected]}
            returnFocus={trigger}
          />
        </Suspense>
      )}
    </div>
  );
}

export function TranscriptAnswer({
  author,
  content,
  renderMarkdown,
}: {
  author?: ReactNode;
  content: string;
  renderMarkdown: (visible: string, fullText: string) => ReactNode;
}) {
  const { body, files } = useMemo(() => transcriptPlan(content), [content]);
  const hasBody = Boolean(body.trim());
  if (!hasBody && !files.length) return null;
  const answer = (
    <>
      {hasBody && (
        <ChatAssistantMessage
          content={body}
          renderMarkdown={({ content: visible }) =>
            renderMarkdown(visible, body)
          }
        />
      )}
      {files.length > 0 && <TranscriptFiles files={files} />}
    </>
  );
  return author ? (
    <div className="hd-answer">
      {author}
      {answer}
    </div>
  ) : (
    answer
  );
}
