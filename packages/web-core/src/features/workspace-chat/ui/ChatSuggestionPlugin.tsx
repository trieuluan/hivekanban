import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { useTypeaheadOpen } from '@vibe/ui/components/TypeaheadOpenContext';
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $isParagraphNode,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
} from 'lexical';
import { useEffect, useRef, useMemo } from 'react';
import { useEntries } from '../model/contexts/EntriesContext';
import { eligible, firstWord } from './chatSuggestions';
import {
  SuggestionService,
  conversation,
  type Preferences,
} from './suggestionService';

function $draft() {
  const root = $getRoot();
  const first = root.getFirstChild();
  if (
    root.getChildrenSize() === 1 &&
    $isParagraphNode(first) &&
    first.isEmpty()
  )
    return { key: root.getKey(), text: '', selection: null };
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
  preferences: Preferences;
  next: boolean;
  inline: boolean;
  vi: boolean;
  delay: number;
};

export function ChatSuggestionPlugin({
  workspace,
  role,
  preferences,
  next,
  inline,
  vi,
  delay,
}: Props) {
  const [editor] = useLexicalComposerContext();
  const { isOpen } = useTypeaheadOpen();
  const { entries } = useEntries();
  const recent = useRef(entries);
  recent.current = entries;
  const service = useMemo(
    () => new SuggestionService(preferences),
    [preferences]
  );
  const dismissed = useRef('');
  const trigger = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (next) trigger.current?.();
  }, [entries, next]);
  useEffect(() => {
    if (isOpen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let shown:
      | { key: string; text: string; suffix: string; element: HTMLElement }
      | undefined;
    let composing = false;
    let remainder: string | undefined;
    let turn = '';
    const read = () => editor.getEditorState().read($draft);
    function clear() {
      clearTimeout(timer);
      timer = undefined;
      request?.abort();
      request = undefined;
      shown?.element.removeAttribute('data-chat-suggestion');
      shown = undefined;
    }
    function focused(empty = false) {
      const root = editor.getRootElement();
      return (
        !!root &&
        root.ownerDocument.hasFocus() &&
        !root.ownerDocument.hidden &&
        (empty || root === root.ownerDocument.activeElement) &&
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
        !focused(!text) ||
        current?.key !== key ||
        current.text !== text
      )
        return;
      shown = { key, text, suffix, element };
      element.setAttribute('data-chat-suggestion', suffix);
    }

    async function suggest() {
      timer = undefined;
      const draft = read();
      if (
        !draft ||
        !focused(!draft.text) ||
        !editor.getRootElement()?.getClientRects().length
      )
        return;
      const { key, text } = draft;
      if (text ? !inline || !eligible(text) : !next) return;
      const info = conversation(recent.current);
      if (!text && (!info.reply || info.turn === dismissed.current)) return;
      turn = text ? '' : info.turn;
      const controller = new AbortController();
      request = controller;
      try {
        const suffix = await service.suggest(
          text,
          info,
          role,
          workspace,
          vi,
          controller.signal
        );
        if (controller === request && !controller.signal.aborted)
          show(key, text, suffix);
      } finally {
        if (request === controller) request = undefined;
      }
    }
    function schedule() {
      clear();
      if (!focused(true)) return;
      const cli = ['claude', 'codex', 'gemini'].includes(
        preferences.suggestion_provider
      );
      timer = setTimeout(
        suggest,
        cli ? 1000 : Math.min(600, Math.max(400, delay || 500))
      );
    }
    function refresh() {
      if (next && read()?.text === '') {
        const current = conversation(recent.current);
        if (turn === current.turn && (shown || request) && current.reply)
          return;
        schedule();
      }
    }
    trigger.current = refresh;
    window.addEventListener('blur', clear);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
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
      if (root) refresh();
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
        else if (next && read()?.text === '') {
          if (!shown && !request && !timer) refresh();
        } else if (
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
      if (!draft.text) dismissed.current = turn;
      (draft.selection ?? $getRoot().selectEnd()).insertText(insertion);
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
        if (read()?.text === '')
          dismissed.current = conversation(recent.current).turn;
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
      trigger.current = null;
      window.removeEventListener('blur', clear);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
      unregisterUpdate();
      unregisterRoot();
      tab();
      right();
      escape();
    };
  }, [
    editor,
    isOpen,
    role,
    next,
    inline,
    vi,
    preferences,
    service,
    delay,
    workspace,
  ]);
  return null;
}
