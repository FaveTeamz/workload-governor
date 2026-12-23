import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock i18n so the hook's applyLanguage side-effect doesn't require a real
// i18n instance.  The mock provides a `default` export matching the shape
// that useSettings imports (`import i18n from "../i18n"`).
vi.mock('../../frontend/src/i18n', () => ({
  default: { language: 'en', changeLanguage: vi.fn() },
}));

import { useSettings, DEFAULT_SETTINGS } from '../../frontend/src/hooks/useSettings';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADDRESS = 'GABC1234';
const STORAGE_KEY = `wg_settings_${ADDRESS}`;

function dispatchStorageEvent(key: string): void {
  window.dispatchEvent(
    new StorageEvent('storage', {
      key,
      storageArea: window.localStorage,
    }),
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useSettings — cross-tab sync', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('two tabs converge: picks up a new value written by another tab', () => {
    const { result } = renderHook(() => useSettings(ADDRESS));

    // Confirm initial defaults.
    expect(result.current.settings.theme).toBe(DEFAULT_SETTINGS.theme);

    // Simulate another tab writing a changed setting then firing the event.
    act(() => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...DEFAULT_SETTINGS, theme: 'dark' }),
      );
      dispatchStorageEvent(STORAGE_KEY);
    });

    expect(result.current.settings.theme).toBe('dark');
  });

  it('corrupt value is ignored: hook keeps last-known-good defaults', () => {
    const { result } = renderHook(() => useSettings(ADDRESS));

    const beforeSync = { ...result.current.settings };

    // Simulate another tab writing corrupt JSON then firing the event.
    act(() => {
      localStorage.setItem(STORAGE_KEY, '{ this is not valid json ');
      dispatchStorageEvent(STORAGE_KEY);
    });

    // load() falls back to defaults on JSON.parse failure, so state should
    // equal defaults and must not throw.
    expect(result.current.settings).toEqual(beforeSync);
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('listener is removed on unmount: no event listener leak', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const { unmount } = renderHook(() => useSettings(ADDRESS));

    // Collect every 'storage' listener that was registered.
    const addedListeners = addSpy.mock.calls
      .filter(([type]) => type === 'storage')
      .map(([, fn]) => fn);

    expect(addedListeners.length).toBeGreaterThan(0);

    unmount();

    // Every registered 'storage' listener must have been removed.
    const removedListeners = removeSpy.mock.calls
      .filter(([type]) => type === 'storage')
      .map(([, fn]) => fn);

    for (const listener of addedListeners) {
      expect(removedListeners).toContain(listener);
    }
  });
});
