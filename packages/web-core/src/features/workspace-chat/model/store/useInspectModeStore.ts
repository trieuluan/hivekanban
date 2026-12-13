import { create } from 'zustand';

// The preview and composer live in different panels. Bind the actual session
// instead of broadcasting markdown to every mounted editor.
export type FeedbackSink = {
  session: string;
  canSend: boolean;
  submit: (text: string, images: File[], direct: boolean) => Promise<boolean>;
};
export const useInspectModeStore = create<{
  byWorkspace: Record<string, FeedbackSink | undefined>;
}>(() => ({ byWorkspace: {} }));
export function bindFeedback(workspace: string, sink: FeedbackSink) {
  const update = (value?: FeedbackSink) =>
    useInspectModeStore.setState((s) => ({
      byWorkspace: { ...s.byWorkspace, [workspace]: value },
    }));
  update(sink);
  return () => {
    if (useInspectModeStore.getState().byWorkspace[workspace] === sink)
      update();
  };
}
