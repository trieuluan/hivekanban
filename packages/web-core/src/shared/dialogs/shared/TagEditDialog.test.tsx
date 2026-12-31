// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { TagEditDialog } from './TagEditDialog';

const { createTag, hide, resolve } = vi.hoisted(() => ({
  createTag: vi.fn(),
  hide: vi.fn(),
  resolve: vi.fn(),
}));
vi.mock('@/shared/lib/api', () => ({
  tagsApi: { create: createTag, update: vi.fn() },
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: true, hide, resolve }),
  show: vi.fn(),
  remove: vi.fn(),
  hide: vi.fn(),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('blocks dismissal while saving, reports an error and retries', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<unknown>();
  createTag.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({});
  try {
    await act(async () =>
      root.render(
        <HotkeysProvider>
          <TagEditDialog tag={null} />
        </HotkeysProvider>
      )
    );
    const input = document.querySelector<HTMLInputElement>('#tag-name')!;
    const content =
      document.querySelector<HTMLTextAreaElement>('#tag-content')!;
    const change = async (
      element: HTMLInputElement | HTMLTextAreaElement,
      value: string
    ) => {
      const setter = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(element),
        'value'
      )!.set!;
      await act(async () => {
        setter.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await change(input, 'example');
    await change(content, 'body');
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(text)
      )!;
    const save = button('buttons.create');
    await act(async () => {
      save.click();
      save.click();
    });
    expect(createTag).toHaveBeenCalledTimes(1);
    expect(save.disabled).toBe(true);
    expect(button('buttons.cancel').disabled).toBe(true);
    expect(document.querySelector('button .lucide-x')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    const overlay =
      document.querySelector('[role=dialog]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      save.click();
    });
    expect(hide).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(createTag).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('HTTP 500'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('HTTP 500');
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    expect(createTag).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith('saved');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
