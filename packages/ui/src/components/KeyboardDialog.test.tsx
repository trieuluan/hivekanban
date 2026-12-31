// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { Dialog, DialogTitle } from './KeyboardDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// Menu and dialog must share one DismissableLayer: two copies each save and
// restore body.style.pointerEvents and leave the app stuck on 'none'.
it('keeps focus guards and restores clicks after a menu opens a dialog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(
    document.body.appendChild(document.createElement('div'))
  );
  const render = (menu: boolean, dialog: boolean) =>
    act(async () =>
      root.render(
        <HotkeysProvider>
          <DropdownMenu.Root open={menu}>
            <DropdownMenu.Trigger>menu</DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content>item</DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Dialog open={dialog}>
            <DialogTitle>Dialog</DialogTitle>
          </Dialog>
        </HotkeysProvider>
      )
    );

  for (let i = 0; i < 3; i++) {
    await render(true, false);
    await render(true, true);
    await render(false, true);
    expect(document.querySelectorAll('[data-radix-focus-guard]')).toHaveLength(
      2
    );
    await render(false, false);
    expect(document.body.style.pointerEvents).not.toBe('none');
  }
  act(() => root.unmount());
});

it('unlocks after closing a dialog while its menu exit animation is pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const computedStyle = window.getComputedStyle.bind(window);
  const spy = vi
    .spyOn(window, 'getComputedStyle')
    .mockImplementation((node, pseudo) => {
      const style = computedStyle(node, pseudo);
      if (
        !(node instanceof HTMLElement) ||
        !node.hasAttribute('data-test-menu')
      )
        return style;
      return new Proxy(style, {
        get(target, property) {
          if (property === 'animationName')
            return node.dataset.state === 'closed' ? 'menu-exit' : 'none';
          return Reflect.get(target, property, target);
        },
      });
    });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = (menu: boolean, dialog: boolean) =>
    act(async () => {
      root.render(
        <HotkeysProvider>
          <DropdownMenu.Root open={menu}>
            <DropdownMenu.Trigger>Menu</DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content data-test-menu="">
                Item
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Dialog open={dialog}>
            <DialogTitle>Dialog</DialogTitle>
          </Dialog>
        </HotkeysProvider>
      );
    });
  try {
    await render(true, false);
    await render(true, true);
    expect(document.body.style.pointerEvents).toBe('none');
    await render(false, true);
    expect(document.body.style.pointerEvents).toBe('none');
    expect(
      document.querySelector('[data-test-menu][data-state="closed"]')
    ).not.toBeNull();
    await render(false, false);
    const menu = document.querySelector(
      '[data-test-menu][data-state="closed"]'
    )!;
    expect(menu).not.toBeNull();
    const whileAnimating = document.body.style.pointerEvents;
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    const animationEnd = new Event('animationend', { bubbles: true });
    Object.defineProperty(animationEnd, 'animationName', {
      value: 'menu-exit',
    });
    await act(async () => menu.dispatchEvent(animationEnd));
    expect(document.querySelector('[data-test-menu]')).toBeNull();
    const afterUnmount = document.body.style.pointerEvents;
    expect({ whileAnimating, afterUnmount }).toEqual({
      whileAnimating: '',
      afterUnmount: '',
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    spy.mockRestore();
    document.body.style.pointerEvents = '';
    vi.unstubAllGlobals();
  }
});

it('keeps the background locked until the last stacked dialog closes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.style.pointerEvents = 'auto';
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = (parent: boolean, child: boolean) =>
    act(async () => {
      root.render(
        <HotkeysProvider>
          <Dialog open={parent}>
            <DialogTitle>Parent</DialogTitle>
          </Dialog>
          <Dialog open={child}>
            <DialogTitle>Child</DialogTitle>
          </Dialog>
        </HotkeysProvider>
      );
    });
  try {
    await render(true, false);
    await render(true, true);
    await render(true, false);
    expect(document.body.style.pointerEvents).toBe('none');
    await render(false, false);
    expect(document.body.style.pointerEvents).toBe('auto');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    document.body.style.pointerEvents = '';
    vi.unstubAllGlobals();
  }
});

it('closes only the top dialog on Escape and restores focus through the stack', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const closeParent = vi.fn();
  const closeChild = vi.fn();
  const render = (parent: boolean, child: boolean, menu = false) =>
    act(async () => {
      root.render(
        <HotkeysProvider>
          <button id="popup-trigger">Menu trigger</button>
          {menu && (
            <div role="menu" aria-labelledby="popup-trigger">
              <button role="menuitem">Open dialog</button>
            </div>
          )}
          <Dialog open={parent} onOpenChange={closeParent}>
            <DialogTitle>Parent</DialogTitle>
            <button id="child-trigger">Open child dialog</button>
          </Dialog>
          <Dialog open={child} onOpenChange={closeChild}>
            <DialogTitle>Child</DialogTitle>
          </Dialog>
        </HotkeysProvider>
      );
    });

  try {
    await render(false, false, true);
    host.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    await render(true, false, true);
    await render(true, false);
    document.getElementById('child-trigger')?.focus();
    await render(true, true);
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
    expect(closeChild).toHaveBeenCalledExactlyOnceWith(false);
    expect(closeParent).not.toHaveBeenCalled();
    await render(true, false);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement?.id).toBe('child-trigger');
    await render(false, false);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement?.id).toBe('popup-trigger');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
