import type { SuggestionActivity } from './suggestionActivity';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { $isMentionPillNode } from '@vibe/ui/components/mention-pill-node';
import { useTypeaheadOpen } from '@vibe/ui/components/TypeaheadOpenContext';
import {
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalNode,
} from 'lexical';
import { useEffect, useMemo, useRef } from 'react';
import type { PatchTypeWithKey } from '@/shared/hooks/useConversationHistory/types';
import { useEntriesOptional } from '../model/contexts/EntriesContext';
import { continuation, eligible, firstWord } from './chatSuggestions';
import {
  SuggestionService,
  conversation,
  type Preferences,
  nextContext,
  nextSkipReason,
  type NextCard,
} from './suggestionService';

const EMPTY_ENTRIES: PatchTypeWithKey[] = [];

function mentionSummaryToken(pill: LexicalNode): string {
  if (!$isMentionPillNode(pill)) return '';
  const data = pill.getData();
  const base = data.value.split('/').pop() || data.value;
  const clean = base
    .replace(/[@#/`\r\n]+/g, ' ')
    .replace(/\b[\w-]{32,}\b/g, 'file')
    .trim();
  return clean.slice(0, 24) || data.kind;
}

export function $readSuggestionDraft() {
  const root = $getRoot();
  const first = root.getFirstChild();
  if (
    // MarkdownSyncPlugin clears the root on empty controlled values.
    root.isEmpty() ||
    (root.getChildrenSize() === 1 && $isParagraphNode(first) && first.isEmpty())
  )
    return { key: root.getKey(), text: '', trailingText: '', selection: null };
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
    paragraph.getParent()?.getChildrenSize() !== 1 ||
    node !== paragraph.getLastChild()
  )
    return;
  const children = paragraph.getChildren();
  if (children.length === 1) {
    const content = node.getTextContent();
    return {
      key: node.getKey(),
      text: content,
      trailingText: content,
      selection,
    };
  }
  const parts: string[] = [];
  for (const child of children) {
    if ($isTextNode(child) && child.isSimpleText() && child.getFormat() === 0) {
      parts.push(child.getTextContent());
    } else if ($isMentionPillNode(child)) {
      parts.push(mentionSummaryToken(child));
    } else {
      return;
    }
  }
  return {
    key: node.getKey(),
    text: parts.join(''),
    trailingText: node.getTextContent(),
    selection,
  };
}

type Props = {
  card?: NextCard;
  activity?: SuggestionActivity;
  sessionId?: string;
  scope?: string;

  sentTurn?: string;
  workspace: string;
  role: 'captain' | 'crew';
  preferences: Preferences;
  next: boolean;
  inline: boolean;
  vi: boolean;
  delay: number;
};

export function ChatSuggestionPlugin({
  card,
  activity,
  sessionId,
  scope = '',

  sentTurn = '',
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
  const entriesCtx = useEntriesOptional();
  const entries = entriesCtx?.entries ?? EMPTY_ENTRIES;
  const currentCard = useRef(card);
  currentCard.current = card;
  const recent = useRef(entries);
  recent.current = entries;
  const service = useMemo(
    () => new SuggestionService(preferences, sessionId),
    [preferences, sessionId]
  );
  const info = useMemo(
    () =>
      next ? conversation(entries, card, scope, role, activity) : undefined,
    [entries, card, scope, role, next, activity]
  );
  const context = info && nextContext(info, sentTurn);
  const skipped = info && !context ? nextSkipReason(info, sentTurn) : undefined;
  const key =
    context &&
    JSON.stringify([
      sessionId,
      info?.automatic ? undefined : info?.turn,

      scope,
      context,
      role,
      workspace,
      vi,
      preferences.suggestion_provider,
      preferences.suggestion_model,
      preferences.suggestion_base_url,
    ]);
  const saved = useRef<{ key: string; suffix: string } | null>(null);
  const currentInfo = useRef(info);
  currentInfo.current = info;
  useEffect(() => {
    if (!key) saved.current = null;
    if (isOpen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingRoot: HTMLElement | undefined;
    function clearPending() {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
      pendingRoot?.removeAttribute('data-chat-suggestion-pending');
      pendingRoot = undefined;
    }
    let shown:
      | { key: string; text: string; suffix: string; element: HTMLElement }
      | undefined;
    let composing = false;
    let remainder: string | undefined;
    let completion:
      | { prefix: string; suffix: string; entries: typeof entries }
      | undefined;

    const read = () => editor.getEditorState().read($readSuggestionDraft);
    function status(reason?: string) {
      const root = editor.getRootElement();
      if (reason) root?.setAttribute('data-chat-suggestion-status', reason);
      else root?.removeAttribute('data-chat-suggestion-status');
    }
    function clear() {
      status();
      clearTimeout(timer);
      timer = undefined;
      clearPending();
      request?.abort();
      request = undefined;
      shown?.element.style.removeProperty('--suggestion-indent');
      shown?.element.removeAttribute('data-chat-suggestion');
      shown?.element.removeAttribute('data-chat-suggestion-hint');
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
      status('shown');
      shown = { key, text, suffix, element };
      element.setAttribute('data-chat-suggestion', suffix);
      if (text) {
        // Measure after Lexical has reconciled. Ignore frames superseded by edits.
        const preview = shown;
        requestAnimationFrame(() => {
          if (shown !== preview || !element.parentElement) return;
          const range = element.ownerDocument.createRange();
          range.selectNodeContents(element);
          const rects = range.getClientRects();
          const last = rects[rects.length - 1];
          if (last)
            element.style.setProperty(
              '--suggestion-indent',
              Math.max(
                0,
                last.right - element.parentElement.getBoundingClientRect().left
              ) + 'px'
            );
        });
      }
      if (!text) {
        element.setAttribute('data-chat-suggestion-hint', 'Tab');
      } else {
        element.removeAttribute('data-chat-suggestion-hint');
      }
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
      const { key: elementKey, text, trailingText } = draft;
      if (text) {
        if (!inline || (trailingText !== text && !eligible(trailingText)))
          return;
      } else if (!next) return;
      const source = recent.current;
      const input =
        currentInfo.current ??
        (text
          ? conversation(source, currentCard.current, scope, role)
          : undefined);
      if (!input || (!text && !key)) return;
      const controller = new AbortController();
      request = controller;
      // Local and cached results settle before this timer. Keep pending text
      // outside the draft so it cannot be accepted by Tab or copied.
      if (!text) {
        status('pending');
        pendingTimer = setTimeout(() => {
          if (controller !== request || !focused(true) || read()?.text !== '')
            return;
          pendingRoot = editor.getRootElement() ?? undefined;
          pendingRoot?.setAttribute(
            'data-chat-suggestion-pending',
            vi ? 'Đang tạo gợi ý…' : 'Generating suggestion…'
          );
        }, 180);
      }
      try {
        const suffix = await service.suggest(
          text,
          input,
          role,
          workspace,
          vi,
          controller.signal,
          text
            ? undefined
            : (reason) => {
                if (request === controller) status(reason);
              }
        );
        if (controller === request && !controller.signal.aborted) {
          if (!text && key && suffix) saved.current = { key, suffix };
          if (text && suffix)
            completion = { prefix: text, suffix, entries: source };
          show(elementKey, text, suffix);
        }
      } finally {
        if (request === controller) {
          clearPending();
          request = undefined;
        }
      }
    }
    function schedule() {
      clear();
      if (!focused(true)) return;
      const draft = read();
      if (!draft) return;
      if (!draft.text) {
        if (!key) return status(skipped);
        if (saved.current?.key === key) {
          show(draft.key, '', saved.current.suffix);
          return;
        }
      } else {
        if (!inline || !focused()) return;
        // A matching prediction was already validated for this turn. Never
        // transmit a typed prefix just to obtain the same suffix again.
        const text = draft.text;
        const rest =
          (key && saved.current?.key === key
            ? continuation(text, saved.current.suffix)
            : undefined) ??
          (completion &&
          completion.entries === recent.current &&
          text.startsWith(completion.prefix)
            ? continuation(
                text.slice(completion.prefix.length),
                completion.suffix
              )
            : undefined);
        if (rest !== undefined) {
          if (rest) show(draft.key, text, rest);
          return;
        }
      }
      if (!draft.text && currentInfo.current?.native) {
        void suggest();
        return;
      }
      const cli = ['claude', 'codex', 'gemini'].includes(
        preferences.suggestion_provider
      );
      timer = setTimeout(
        suggest,
        cli ? 1000 : Math.min(600, Math.max(400, delay || 500))
      );
    }
    function refresh() {
      if (next && !shown && !request && read()?.text === '') schedule();
    }
    const onFocusCheck = () => {
      if (document.hidden) clear();
      else if (focused(false)) schedule();
      else refresh();
    };
    function blur() {
      if (shown?.text !== '' || document.hidden) clear();
    }
    window.addEventListener('blur', blur);
    window.addEventListener('focus', onFocusCheck);
    document.addEventListener('visibilitychange', onFocusCheck);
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
      previous?.removeEventListener('focus', refresh);
      previous?.removeEventListener('blur', blur);
      previous?.removeEventListener('compositionstart', startComposition);
      previous?.removeEventListener('compositionend', endComposition);
      root?.addEventListener('focus', refresh);
      root?.addEventListener('blur', blur);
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
      const draft = $readSuggestionDraft();
      if (!draft || draft.key !== shown.key || draft.text !== shown.text)
        return false;
      const insertion = word ? firstWord(shown.suffix) : shown.suffix;
      if (!insertion) return false;
      event.preventDefault();
      remainder = shown.suffix.slice(insertion.length);
      clear();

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
        if (read()?.text === '') return false;
        clear();
        if (visible) {
          completion = undefined;
          e.preventDefault();
          e.stopPropagation();
        }
        return visible;
      },
      COMMAND_PRIORITY_HIGH
    );
    return () => {
      clear();

      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', onFocusCheck);
      document.removeEventListener('visibilitychange', onFocusCheck);
      unregisterUpdate();
      unregisterRoot();
      tab();
      right();
      escape();
    };
  }, [
    editor,
    sessionId,
    scope,
    key,
    skipped,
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
