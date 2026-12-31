// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { VerificationSettings } from './Verification';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: request,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));

it('keeps settings open while changing repository trust', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = Promise.withResolvers<Response>();
  request
    .mockReset()
    .mockImplementation((url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') return pending.promise;
      return Promise.resolve({
        ok: true,
        json: async () =>
          url.endsWith('/trust')
            ? {
                repos: [
                  {
                    id: 'fake',
                    name: 'Fake',
                    state: 'pending',
                    granted: false,
                  },
                ],
                enabled: false,
                custom: false,
              }
            : url.endsWith('/hooks')
              ? []
              : {
                  enabled: false,
                  checks: [],
                  grants: [],
                  seconds: 30,
                  retries: 0,
                },
      });
    });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <VerificationSettings projectId="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    await act(async () => host.querySelector('button')!.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'Cho phép chạy kiểm thử trên các kho này'
      )
    );
    const grant = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Cho phép chạy kiểm thử trên các kho này'
    )!;
    await act(async () => {
      grant.click();
      grant.click();
    });
    expect(
      request.mock.calls.filter(([, options]) => options?.method === 'PUT')
    ).toHaveLength(1);
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"] .lucide-x')).toBeNull();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const overlay =
      document.querySelector('[role="dialog"]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0 })
      );
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({ ok: false } as Response);
      await pending.promise;
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Không thể cập nhật quyền.')
    );
    expect(grant.disabled).toBe(false);
    request.mockImplementationOnce(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({ repos: [], enabled: true, custom: false }),
      })
    );
    await act(async () => grant.click());
    await vi.waitFor(() =>
      expect(
        request.mock.calls.filter(([, options]) => options?.method === 'PUT')
      ).toHaveLength(2)
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('keeps settings open and prevents duplicate saves until failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = Promise.withResolvers<Response>();
  const config = {
    enabled: false,
    checks: [],
    grants: [],
    seconds: 30,
    retries: 0,
  };
  request.mockReset().mockImplementation((url: string, opts?: RequestInit) => {
    if (opts?.method === 'PUT') return pending.promise;
    return Promise.resolve({
      ok: true,
      json: async () =>
        url.endsWith('/trust')
          ? { repos: [], enabled: false, custom: false }
          : url.endsWith('/hooks')
            ? []
            : config,
    });
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <VerificationSettings projectId="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    await act(async () => host.querySelector('button')!.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Lưu cấu hình')
    );
    const save = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Lưu cấu hình'
    )!;
    await act(async () => {
      save.click();
      save.click();
    });
    expect(
      request.mock.calls.filter(([, options]) => options?.method === 'PUT')
    ).toHaveLength(1);
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"] .lucide-x')).toBeNull();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const overlay =
      document.querySelector('[role="dialog"]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, button: 0 })
      );
      overlay.dispatchEvent(
        new MouseEvent('click', { bubbles: true, button: 0 })
      );
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({ ok: false } as Response);
      await pending.promise;
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Không lưu được cấu hình.')
    );
    expect(save.disabled).toBe(false);
    request.mockImplementationOnce(() =>
      Promise.resolve({ ok: true, json: async () => config })
    );
    await act(async () => save.click());
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    );
    expect(
      request.mock.calls.filter(([, options]) => options?.method === 'PUT')
    ).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
