import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $convertToMarkdownString,
  $convertFromMarkdownString,
  type Transformer,
} from "@lexical/markdown";
import { $getRoot, type EditorState } from "lexical";

const LARGE_DRAFT_THRESHOLD = 1500;
const LARGE_DRAFT_DEBOUNCE_MS = 80;

type MarkdownSyncPluginProps = {
  value: string;
  initialValue?: string;
  onChange?: (markdown: string) => void;
  onEditorStateChange?: (state: EditorState) => void;
  editable: boolean;
  transformers: Transformer[];
};

/**
 * Handles bidirectional markdown synchronization between Lexical editor and external state.
 *
 * Uses an internal ref to prevent infinite update loops during bidirectional sync, and
 * debounces full markdown serialization only for large drafts while flushing on blur.
 */
export function MarkdownSyncPlugin({
  value,
  initialValue,
  onChange,
  onEditorStateChange,
  editable,
  transformers,
}: MarkdownSyncPluginProps) {
  const [editor] = useLexicalComposerContext();
  const lastSerializedRef = useRef<string | undefined>(initialValue);
  const prevTransformersRef = useRef(transformers);
  const isSyncingFromValueRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onEditorStateChangeRef = useRef(onEditorStateChange);
  onEditorStateChangeRef.current = onEditorStateChange;
  const transformersRef = useRef(transformers);
  transformersRef.current = transformers;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPendingFlushRef = useRef(false);

  const cancelPendingSync = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    isPendingFlushRef.current = false;
  }, []);

  const syncFromEditorState = useCallback((editorState: EditorState) => {
    if (!onChangeRef.current) return;
    const markdown = editorState.read(() =>
      $convertToMarkdownString(transformersRef.current),
    );
    if (markdown === lastSerializedRef.current) return;
    lastSerializedRef.current = markdown;
    onChangeRef.current(markdown);
  }, []);

  const flushPendingSync = useCallback(() => {
    const wasPending = isPendingFlushRef.current;
    cancelPendingSync();
    if (!wasPending) return;
    syncFromEditorState(editor.getEditorState());
  }, [cancelPendingSync, editor, syncFromEditorState]);

  // Detect transformer changes and force re-parse
  if (transformers !== prevTransformersRef.current) {
    prevTransformersRef.current = transformers;
    lastSerializedRef.current = undefined;
  }

  // Handle editable state
  useEffect(() => {
    editor.setEditable(editable);
  }, [editor, editable]);

  // Handle controlled value changes (external → editor) before first paint
  // so virtualized rows measure their populated height on Commit 1.
  useLayoutEffect(() => {
    if (value === lastSerializedRef.current) return;

    // Lexical's decorator listener uses React flushSync. Let read-only
    // fences commit in the next microtask, outside this layout effect.
    const discrete =
      editable ||
      (!/^[ \t]*(?:```|~~~)/m.test(value) &&
        Object.keys(editor.getDecorators()).length === 0);
    cancelPendingSync();
    isSyncingFromValueRef.current = true;
    lastSerializedRef.current = value;
    try {
      editor.update(
        () => {
          if (value.trim() === "") {
            $getRoot().clear();
          } else {
            $convertFromMarkdownString(value, transformers);
          }

          // Only position cursor at end if editor already has focus (user is actively editing)
          // This prevents unwanted focus when value changes externally (e.g., panel opening)
          const rootElement = editor.getRootElement();
          if (rootElement?.contains(document.activeElement)) {
            const root = $getRoot();
            const lastNode = root.getLastChild();
            if (lastNode) {
              lastNode.selectEnd();
            }
          }
        },
        discrete ? { discrete: true } : undefined,
      );
    } catch (err) {
      console.error("Failed to parse markdown", err);
    } finally {
      isSyncingFromValueRef.current = false;
    }
  }, [editor, value, transformers, cancelPendingSync, editable]);

  // Handle editor changes (editor → external)
  useEffect(() => {
    const unregisterUpdate = editor.registerUpdateListener(
      ({ editorState }) => {
        onEditorStateChangeRef.current?.(editorState);
        if (isSyncingFromValueRef.current || !onChangeRef.current) return;

        const textSize = editorState.read(() =>
          $getRoot().getTextContentSize(),
        );
        if (textSize <= LARGE_DRAFT_THRESHOLD) {
          cancelPendingSync();
          syncFromEditorState(editorState);
          return;
        }

        isPendingFlushRef.current = true;
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current);
        }
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          if (!isPendingFlushRef.current) return;
          isPendingFlushRef.current = false;
          syncFromEditorState(editor.getEditorState());
        }, LARGE_DRAFT_DEBOUNCE_MS);
      },
    );

    const unregisterRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("focusout", flushPendingSync);
      root?.addEventListener("focusout", flushPendingSync);
    });

    return () => {
      cancelPendingSync();
      unregisterRoot();
      unregisterUpdate();
    };
  }, [
    editor,
    transformers,
    cancelPendingSync,
    flushPendingSync,
    syncFromEditorState,
  ]);

  return null;
}
