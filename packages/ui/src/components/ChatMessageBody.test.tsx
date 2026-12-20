import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatAssistantMessage } from "./ChatAssistantMessage";
import { ChatUserMessage } from "./ChatUserMessage";
import { messagePreview } from "./ChatMessageBody";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);
describe("collapsed transcript", () => {
  it("bounds dense and tall input and preserves Unicode", () => {
    expect(messagePreview("short")).toBe("short");
    expect(messagePreview("a".repeat(1799) + "🙂")).toBe(
      "a".repeat(1799) + "…",
    );
    expect(messagePreview("line\n".repeat(1000))).toBe(
      "line\n".repeat(32) + "…",
    );
  });
  for (const Message of [ChatAssistantMessage, ChatUserMessage]) {
    it(
      Message.name + " expands the latest snapshot and can collapse again",
      () => {
        const view = (content: string) => (
          <Message
            content={content}
            renderMarkdown={({ content }) => content}
          />
        );
        const { container, rerender } = render(view("brief"));
        const button = container.querySelector("button")!;
        expect(button.classList.contains("hidden")).toBe(true);
        const prefix = "a".repeat(100000);
        rerender(view(prefix + "old"));
        expect(button.classList.contains("hidden")).toBe(false);
        rerender(view(prefix + "latest"));
        expect(container.textContent).not.toContain("latest");
        fireEvent.click(button);
        expect(container.textContent).toContain(prefix + "latest");
        fireEvent.click(button);
        expect(container.textContent).not.toContain("latest");
      },
    );
  }
});
