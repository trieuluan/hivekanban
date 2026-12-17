import { $createParagraphNode, $getRoot, createEditor } from 'lexical';
import { expect, it } from 'vitest';
import { $readSuggestionDraft } from './ChatSuggestionPlugin';

it('recognizes cleared and single-paragraph drafts without suggesting over blank lines', () => {
  const editor = createEditor({
    onError: (err) => {
      throw err;
    },
  });
  editor.update(
    () => {
      const root = $getRoot().clear();
      const empty = { key: root.getKey(), text: '', selection: null };
      expect($readSuggestionDraft()).toMatchObject(empty);
      root.append($createParagraphNode());
      expect($readSuggestionDraft()).toMatchObject(empty);
      root.append($createParagraphNode());
      expect($readSuggestionDraft()).toBeUndefined();
    },
    { discrete: true }
  );
});
