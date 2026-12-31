// @vitest-environment jsdom
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MobileDrawer } from './MobileDrawer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('preserves child state and scroll position without retaining a modal', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  function Child() {
    const [value, setValue] = useState('');
    return (
      <div data-scroll>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
    );
  }
  const render = (open: boolean) =>
    root.render(
      <MobileDrawer open={open} onClose={() => {}}>
        <Child />
      </MobileDrawer>
    );
  try {
    await act(async () => render(false));
    const initiallyHidden = host.querySelector('input')!;
    expect(initiallyHidden.closest('[hidden]')).not.toBeNull();
    await act(async () => render(true));
    const input = document.querySelector('input')!;
    expect(input).toBe(initiallyHidden);
    const scroll = document.querySelector<HTMLElement>('[data-scroll]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'filter');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      scroll.scrollTop = 123;
    });
    await act(async () => render(false));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.style.pointerEvents).toBe('');
    await act(async () => render(true));
    expect(document.querySelector('input')).toBe(input);
    expect(input.value).toBe('filter');
    expect(scroll.scrollTop).toBe(123);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('returns focus to the replacement trigger after navigation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const trigger = createRef<HTMLButtonElement>();
  const render = (open: boolean, route: string) =>
    root.render(
      <>
        <button key={route} ref={trigger}>
          {route}
        </button>
        <MobileDrawer open={open} onClose={() => {}} returnFocusRef={trigger}>
          <button>Drawer</button>
        </MobileDrawer>
      </>
    );
  try {
    await act(async () => render(false, 'before'));
    trigger.current!.focus();
    await act(async () => render(true, 'before'));
    await act(async () => render(true, 'after'));
    await act(async () => render(false, 'after'));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(trigger.current)
    );
    await act(async () => render(true, 'after'));
    await act(async () => render(false, 'after'));
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    const otherButton = other.appendChild(document.createElement('button'));
    document.body.appendChild(other);
    otherButton.focus();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(otherButton);
    other.remove();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
