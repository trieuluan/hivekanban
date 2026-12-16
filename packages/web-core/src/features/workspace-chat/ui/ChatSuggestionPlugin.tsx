import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { useTypeaheadOpen } from '@vibe/ui/components/TypeaheadOpenContext';
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $isParagraphNode,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
} from 'lexical';
import { useEffect, useRef } from 'react';
import { useEntries } from '../model/contexts/EntriesContext';
import {
  isAutoTickMessage,
  isGitConfirmationMessage,
  isScheduledWakeupMessage,
} from '../model/autoTick';
import {
  eligible,
  localSuffix,
  cleanSuffix,
  firstWord,
} from './chatSuggestions';

function $draft() {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  const node = selection.anchor.getNode();
  if (
    !$isTextNode(node) ||
    !node.isSimpleText() ||
    node.getFormat() !== 0 ||
    selection.anchor.offset !== node.getTextContentSize()
  )
    return;
  const paragraph = node.getParent();
  if (
    !$isParagraphNode(paragraph) ||
    paragraph.getChildrenSize() !== 1 ||
    paragraph.getParent()?.getChildrenSize() !== 1
  )
    return;
  return { key: node.getKey(), text: node.getTextContent(), selection };
}

type Props = {
  workspace: string;
  role: 'captain' | 'crew';
  router: boolean;
  delay: number;
};

export function ChatSuggestionPlugin({
  workspace,
  role,
  router,
  delay,
}: Props) {
  const [editor] = useLexicalComposerContext();
  const { isOpen } = useTypeaheadOpen();
  const { entries } = useEntries();
  const recent = useRef(entries);
  recent.current = entries;
  useEffect(() => {
    if (isOpen) return;
    const cache = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let shown:
      | { key: string; text: string; suffix: string; element: HTMLElement }
      | undefined;
    let composing = false;
    let remainder: string | undefined;
    let retryAfter = 0;
    const read = () => editor.getEditorState().read($draft);
    function clear() {
      clearTimeout(timer);
      timer = undefined;
      request?.abort();
      request = undefined;
      shown?.element.removeAttribute('data-chat-suggestion');
      shown = undefined;
    }
    function focused() {
      const root = editor.getRootElement();
      return (
        !!root &&
        root === root.ownerDocument.activeElement &&
        editor.isEditable() &&
        !composing &&
        !editor.isComposing()
      );
    }
    function show(key: string, text: string, suffix: string) {
      const current = read();
      const element = editor.getElementByKey(key);
      if (
        !suffix ||
        !element ||
        !focused() ||
        current?.key !== key ||
        current.text !== text
      )
        return;
      shown = { key, text, suffix, element };
      element.setAttribute('data-chat-suggestion', suffix);
    }

    async function suggest() {
      timer = undefined;
      if (!focused()) return;
      const draft = read();
      if (!draft || !eligible(draft.text)) return;
      const { key, text } = draft;
      const past: string[] = [];
      let reply = '';
      const list = recent.current;
      for (
        let i = list.length - 1;
        i >= Math.max(0, list.length - 80) && past.length < 12;
        i--
      ) {
        const entry = list[i];
        if (entry.type !== 'NORMALIZED_ENTRY') continue;
        const { content, entry_type } = entry.content;
        if (entry_type.type === 'assistant_message' && !reply) {
          const excerpt = content.slice(0, 320).split('\n')[0];
          if (eligible(excerpt)) reply = excerpt;
        }
        if (
          entry_type.type === 'user_message' &&
          eligible(content) &&
          !isAutoTickMessage(content) &&
          !isScheduledWakeupMessage(content) &&
          !isGitConfirmationMessage(content)
        )
          past.push(content);
      }
      const local = localSuffix(text, past);
      if (local) {
        show(key, text, local);
        return;
      }
      if (!router || Date.now() < retryAfter) return;
      const context = JSON.stringify({
        role,
        workspace: eligible(workspace) ? workspace.slice(0, 80) : undefined,
        previous: past[0]?.slice(0, 220),
        reply,
      });
      const id = JSON.stringify([context, text]);
      if (cache.has(id)) {
        show(key, text, cache.get(id)!);
        return;
      }
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        const response = await fetch('/api/chat-suggestions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ prefix: text, context }),
        });
        if (!response.ok) throw new Error('unavailable');
        const result = await response.json();
        if (controller.signal.aborted || controller !== request) return;
        const suffix = cleanSuffix(
          text,
          typeof result.data === 'string' ? result.data : ''
        );
        if (cache.size >= 32) cache.delete(cache.keys().next().value!);
        cache.set(id, suffix);
        show(key, text, suffix);
      } catch {
        if (request === controller) retryAfter = Date.now() + 15000;
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = undefined;
      }
    }

    function schedule() {
      clear();
      if (focused())
        timer = setTimeout(suggest, Math.min(600, Math.max(400, delay || 500)));
    }
    function startComposition() {
      composing = true;
      clear();
    }
    function endComposition() {
      composing = false;
      schedule();
    }
    const unregisterRoot = editor.registerRootListener((root, previous) => {
      clear();
      previous?.removeEventListener('blur', clear);
      previous?.removeEventListener('compositionstart', startComposition);
      previous?.removeEventListener('compositionend', endComposition);
      root?.addEventListener('blur', clear);
      root?.addEventListener('compositionstart', startComposition);
      root?.addEventListener('compositionend', endComposition);
    });
    const unregisterUpdate = editor.registerUpdateListener(
      ({ dirtyLeaves, dirtyElements, editorState, prevEditorState }) => {
        if (remainder !== undefined) {
          const rest = remainder;
          remainder = undefined;
          const current = read();
          if (current) show(current.key, current.text, rest);
          return;
        }
        if (dirtyLeaves.size || dirtyElements.size) schedule();
        else if (
          !editorState
            .read($getSelection)
            ?.is(prevEditorState.read($getSelection))
        )
          clear();
      }
    );
    function accept(event: KeyboardEvent, word: boolean) {
      if (
        !shown ||
        !focused() ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return false;
      const draft = $draft();
      if (!draft || draft.key !== shown.key || draft.text !== shown.text)
        return false;
      const insertion = word ? firstWord(shown.suffix) : shown.suffix;
      if (!insertion) return false;
      event.preventDefault();
      remainder = shown.suffix.slice(insertion.length);
      clear();
      draft.selection.insertText(insertion);
      return true;
    }
    const tab = editor.registerCommand(
      KEY_TAB_COMMAND,
      (e) => accept(e, false),
      COMMAND_PRIORITY_HIGH
    );
    const right = editor.registerCommand(
      KEY_ARROW_RIGHT_COMMAND,
      (e) => accept(e, true),
      COMMAND_PRIORITY_HIGH
    );
    const escape = editor.registerCommand(
      KEY_ESCAPE_COMMAND,
      (e) => {
        if (!shown && !request && !timer) return false;
        const visible = !!shown;
        clear();
        if (visible) {
          e.preventDefault();
          e.stopPropagation();
        }
        return visible;
      },
      COMMAND_PRIORITY_HIGH
    );
    return () => {
      clear();
      unregisterUpdate();
      unregisterRoot();
      tab();
      right();
      escape();
    };
  }, [editor, isOpen, role, router, delay, workspace]);
  return null;
}
