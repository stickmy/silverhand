import type { ChangelogEntryDto } from '@silverhand/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

type StorageStub = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function stubGlobalStorage(storage: StorageStub | null): void {
  const scope = globalThis as { localStorage?: unknown };
  if (storage === null) delete scope.localStorage;
  else scope.localStorage = storage;
}

async function loadModule(storage: StorageStub | null) {
  vi.resetModules();
  stubGlobalStorage(storage);
  return import('./changelog-storage');
}

function workingStorage(initial: string | null = null): StorageStub {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
}

function brokenStorage(): StorageStub {
  return {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
    removeItem: () => {
      throw new Error('denied');
    },
  };
}

function makeEntry(overrides: Partial<ChangelogEntryDto>): ChangelogEntryDto {
  return {
    id: 'cl-1',
    version: '0.5.7',
    platform: 'desktop',
    title: 'Release 0.5.7',
    body_markdown: '- Item',
    status: 'published',
    published_at: 1_700_000_000_000,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

afterEach(() => {
  stubGlobalStorage(null);
});

describe('changelog-storage', () => {
  it('persists seen versions across module reloads and hides subsequent notices', async () => {
    const storage = workingStorage();
    const mod1 = await loadModule(storage);
    const entries = [makeEntry({ version: '0.5.7', platform: 'desktop' })];

    expect(mod1.findPendingChangelogForVersion(entries, '0.5.7')?.id).toBe('cl-1');
    mod1.markChangelogVersionSeen('0.5.7');
    expect(mod1.findPendingChangelogForVersion(entries, '0.5.7')).toBeNull();

    const mod2 = await loadModule(storage);
    expect(mod2.hasSeenChangelogVersion('0.5.7')).toBe(true);
    expect(mod2.findPendingChangelogForVersion(entries, '0.5.7')).toBeNull();
    expect(
      mod2.findPendingChangelogForVersion([makeEntry({ version: '0.5.8' })], '0.5.8'),
    ).not.toBeNull();
  });

  it("prefers a platform-specific release over an 'all' release for the same version", async () => {
    const mod = await loadModule(workingStorage());
    const allEntry = makeEntry({ id: 'cl-all', version: '0.5.7', platform: 'all' });
    const desktopEntry = makeEntry({ id: 'cl-desk', version: '0.5.7', platform: 'desktop' });

    expect(mod.findPendingChangelogForVersion([allEntry, desktopEntry], '0.5.7')?.id).toBe(
      'cl-desk',
    );
    expect(mod.findPendingChangelogForVersion([allEntry], '0.5.7')?.id).toBe('cl-all');
  });

  it('ignores draft entries and survives unusable localStorage', async () => {
    const mod = await loadModule(brokenStorage());
    const draft = makeEntry({ version: '0.5.7', status: 'draft' });
    const pub = makeEntry({ version: '0.5.7', status: 'published' });

    expect(mod.findPendingChangelogForVersion([draft], '0.5.7')).toBeNull();
    expect(mod.findPendingChangelogForVersion([pub], '0.5.7')?.id).toBe('cl-1');
    expect(() => mod.markChangelogVersionSeen('0.5.7')).not.toThrow();
    expect(mod.findPendingChangelogForVersion([pub], '0.5.7')).toBeNull();
  });
});
