import { expect, it, vi } from 'vitest';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { useArtifacts } from './useArtifacts';

vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options,
}));

function read(signal: AbortSignal) {
  const query = useArtifacts() as unknown as {
    queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
  };
  return query.queryFn({ signal });
}

it('reads the Classic artifact index through the host transport with cancellation', async () => {
  const data = { project: [] };
  const signal = new AbortController().signal;
  vi.mocked(makeLocalApiRequest).mockResolvedValueOnce(
    Response.json({ success: true, data })
  );
  await expect(read(signal)).resolves.toEqual(data);
  expect(makeLocalApiRequest).toHaveBeenCalledWith('/api/artifacts', {
    signal,
  });
});

it('rejects a failed envelope even when the transport succeeds', async () => {
  vi.mocked(makeLocalApiRequest).mockResolvedValueOnce(
    Response.json({ success: false, message: 'Unavailable' })
  );
  await expect(read(new AbortController().signal)).rejects.toThrow(
    'Unavailable'
  );
});
