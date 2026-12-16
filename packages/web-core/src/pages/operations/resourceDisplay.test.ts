import { describe, expect, it } from 'vitest';
import { displayCachePath, size } from './resourceDisplay';

describe('Crew cleanup preview', () => {
  it('shows only the selected intermediate directories for Cargo', () => {
    expect(displayCachePath('repo/target/debug')).toBe(
      'repo/target/debug/{build, incremental, deps, .fingerprint}'
    );
    expect(displayCachePath('repo/.next/cache')).toBe('repo/.next/cache');
  });

  it('uses binary units for measured disk usage', () => {
    expect(size(0)).toBe('0 B');
    expect(size(1024)).toBe('1 KiB');
    expect(size(2 ** 30)).toBe('1 GiB');
  });
});
