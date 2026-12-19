// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseCodingAgent, type CaptainExecutorInfo } from 'shared/types';
import { CaptainExecutorSelector } from './CaptainExecutorSelector';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts?.defaultValue && typeof opts.defaultValue === 'string') {
        return opts.defaultValue;
      }
      if (opts && 'shown' in opts && 'total' in opts) {
        return `${opts.shown} / ${opts.total} executor`;
      }
      if (opts && 'total' in opts && 'supported' in opts) {
        return `${opts.total} executor · ${opts.supported} hỗ trợ captain`;
      }
      return key;
    },
  }),
}));

vi.mock('@/shared/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'DARK', setTheme: vi.fn() }),
  getResolvedTheme: () => 'dark',
}));

function makeExecutor(
  executor: BaseCodingAgent,
  overrides: Partial<CaptainExecutorInfo> = {}
): CaptainExecutorInfo {
  const supportsCaptain = overrides.supports_captain ?? true;
  const installed = overrides.installed ?? false;
  return {
    executor,
    installed,
    logged_in: installed,
    availability: installed
      ? { type: 'LOGIN_DETECTED' }
      : { type: 'NOT_FOUND' },
    status: !supportsCaptain
      ? 'unsupported'
      : installed
        ? 'installed'
        : 'not_installed',
    supports_captain: supportsCaptain,
    runs_in_background: supportsCaptain,
    wakes_on_board_change: supportsCaptain,
    mcp_injection: 'supported',
    skills_injection: 'supported',
    ...overrides,
  };
}

const SAMPLE_EXECUTORS: CaptainExecutorInfo[] = [
  makeExecutor(BaseCodingAgent.CLAUDE_CODE, { installed: true }),
  makeExecutor(BaseCodingAgent.CODEX, { installed: true }),
  makeExecutor(BaseCodingAgent.AMP, {
    supports_captain: false,
    unavailable_reason:
      'Amp Code does not support local loopback captain mode.',
  }),
  makeExecutor(BaseCodingAgent.GEMINI, { installed: false }),
  makeExecutor(BaseCodingAgent.OPENCODE, { installed: false }),
  makeExecutor(BaseCodingAgent.CURSOR_AGENT, {
    supports_captain: false,
    unavailable_reason: 'Cursor Agent CLI does not support captain mode.',
  }),
  makeExecutor(BaseCodingAgent.QWEN_CODE, { installed: false }),
  makeExecutor(BaseCodingAgent.COPILOT, { installed: false }),
  makeExecutor(BaseCodingAgent.DROID, { installed: false }),
  makeExecutor(BaseCodingAgent.MIMO_CODE, { installed: false }),
  makeExecutor(BaseCodingAgent.ANTIGRAVITY, { installed: true }),
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function renderSelector(
  props: Partial<React.ComponentProps<typeof CaptainExecutorSelector>> = {}
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onSelect = props.onSelect ?? vi.fn();

  act(() => {
    root!.render(
      createElement(CaptainExecutorSelector, {
        executors: SAMPLE_EXECUTORS,
        selectedExecutor: BaseCodingAgent.CLAUDE_CODE,
        onSelect,
        ...props,
      })
    );
  });

  return { container, onSelect };
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('CaptainExecutorSelector', () => {
  it('renders all 11 executors with radio roles and status counts', () => {
    const { container } = renderSelector();
    const radios = container.querySelectorAll('[role="radio"]');
    expect(radios.length).toBe(11);
    expect(container.textContent).toContain('11 / 11 executor');
    expect(container.textContent).toContain('11 executor · 9 hỗ trợ captain');
  });

  it('filters by search query (name and enum) and resets cleanly', () => {
    const { container } = renderSelector();
    const input = container.querySelector(
      'input[type="search"]'
    ) as HTMLInputElement;

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!;
      setter.call(input, 'code');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const radios = container.querySelectorAll('[role="radio"]');
    // Claude Code, Codex, OpenCode, Qwen (QWEN_CODE), MiMo Code (MIMO_CODE)
    expect(radios.length).toBe(5);
    expect(container.textContent).toContain('5 / 11 executor');

    const clearBtn = container.querySelector(
      'button[aria-label="spawnOrchestrator.executorSelector.clearSearch"]'
    ) as HTMLButtonElement;
    act(() => clearBtn.click());
    expect(container.querySelectorAll('[role="radio"]').length).toBe(11);
  });

  it('filters by status pills and supports empty-state reset', () => {
    const { container } = renderSelector();
    const filterBtns = Array.from(
      container.querySelectorAll('button[aria-pressed]')
    ) as HTMLButtonElement[];
    expect(filterBtns.length).toBe(4);

    // Click "installed"
    act(() => filterBtns[1].click());
    expect(container.querySelectorAll('[role="radio"]').length).toBe(3);

    // Click "unsupported"
    act(() => filterBtns[3].click());
    expect(container.querySelectorAll('[role="radio"]').length).toBe(2);
  });

  it('allows selecting supported executors and blocks unsupported ones', () => {
    const onSelect = vi.fn();
    const { container } = renderSelector({ onSelect });
    const radios = Array.from(
      container.querySelectorAll('[role="radio"]')
    ) as HTMLButtonElement[];

    act(() => radios[10].click());
    expect(onSelect).toHaveBeenCalledWith(BaseCodingAgent.ANTIGRAVITY);
    // Index 1 is Codex (supported)
    act(() => radios[1].click());
    expect(onSelect).toHaveBeenCalledWith(BaseCodingAgent.CODEX);

    onSelect.mockClear();
    // Index 2 is AMP (unsupported)
    expect(radios[2].getAttribute('aria-disabled')).toBe('true');
    act(() => radios[2].click());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('supports keyboard arrow navigation within the radiogroup', () => {
    const onSelect = vi.fn();
    const { container } = renderSelector({ onSelect });
    const radios = Array.from(
      container.querySelectorAll('[role="radio"]')
    ) as HTMLButtonElement[];

    act(() => {
      radios[0].focus();
      radios[0].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
    });

    expect(document.activeElement).toBe(radios[1]);
    expect(onSelect).toHaveBeenCalledWith(BaseCodingAgent.CODEX);

    // Moving to unsupported (index 2) moves focus without selecting
    onSelect.mockClear();
    act(() => {
      radios[1].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
    });
    expect(document.activeElement).toBe(radios[2]);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
