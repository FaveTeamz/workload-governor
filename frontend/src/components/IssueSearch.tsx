/**
 * IssueSearch
 *
 * Two cooperating capabilities live in this component:
 *
 * 1. Debounced search input (closes #811): the debounce interval is exposed
 *    as the `debounceMs` prop (default: 300 ms) so callers can tune it and
 *    tests can use 0 ms. Rendered with `onSearch` only.
 *
 * 2. Named preset support for repeated triage queries (closes #1449),
 *    scoped per organisation:
 *
 *      localStorage["issue-search-presets:<orgId>"] =
 *      { "version": 1, "orgId": "<orgId>",
 *        "presets": [ { "name": "My preset", "query": "bug label:P1", "filter": "open" } ] }
 *
 *    Rules:
 *      - Each organisation has its own independent preset list.
 *      - Applying a preset restores its query/filter and resets pagination to 1.
 *      - Deleting a preset never alters the live query in the search bar.
 *      - Corrupt storage values are silently discarded.
 *
 * Rendered with `onChange` (plus orgId/query/filter/page) for the preset UI.
 */

import React, { useEffect, useRef, useState } from 'react';

// ---------------------------------------------------------------------------
// Preset constants and types
// ---------------------------------------------------------------------------

export const PRESET_SCHEMA_VERSION = 1 as const;

/** localStorage key for a given org. */
export function storageKey(orgId: string): string {
  return `issue-search-presets:${orgId}`;
}

export interface SearchPreset {
  /** Human-readable label chosen by the user. */
  name: string;
  /** The search query string. */
  query: string;
  /** An optional filter token (e.g. "open", "closed", "assigned"). */
  filter: string;
}

/** Versioned storage envelope written to localStorage. */
export interface PresetStore {
  version: typeof PRESET_SCHEMA_VERSION;
  orgId: string;
  presets: SearchPreset[];
}

// ---------------------------------------------------------------------------
// Pure helpers — no React, fully testable in isolation
// ---------------------------------------------------------------------------

/** Validates an arbitrary value as a well-formed PresetStore. */
export function validatePresetStore(raw: unknown): raw is PresetStore {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;

  if (obj['version'] !== PRESET_SCHEMA_VERSION) return false;
  if (typeof obj['orgId'] !== 'string' || obj['orgId'].trim() === '') return false;
  if (!Array.isArray(obj['presets'])) return false;

  for (const item of obj['presets'] as unknown[]) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
    const p = item as Record<string, unknown>
    if (typeof p['name'] !== 'string' || p['name'].trim() === '') return false
    if (typeof p['query'] !== 'string') return false
    if (typeof p['filter'] !== 'string') return false
  }
  return true
}

/** Loads presets for `orgId` from localStorage. Returns `[]` on any error. */
export function loadPresets(orgId: string, storage: Storage = localStorage): SearchPreset[] {
  try {
    const raw = storage.getItem(storageKey(orgId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!validatePresetStore(parsed)) return [];
    // Guard: ignore presets stored under a different org key.
    if (parsed.orgId !== orgId) return [];
    return parsed.presets;
  } catch {
    return [];
  }
}

/** Persists the preset list for `orgId` to localStorage. */
export function savePresets(
  orgId: string,
  presets: SearchPreset[],
  storage: Storage = localStorage,
): void {
  const store: PresetStore = { version: PRESET_SCHEMA_VERSION, orgId, presets };
  storage.setItem(storageKey(orgId), JSON.stringify(store));
}

/** Adds a preset; no-ops (returns input) when the name already exists. */
export function addPreset(existing: SearchPreset[], next: SearchPreset): SearchPreset[] {
  if (existing.some((p) => p.name === next.name)) return existing;
  return [...existing, next];
}

/** Removes the preset with `name`; never mutates the input. */
export function deletePreset(existing: SearchPreset[], name: string): SearchPreset[] {
  return existing.filter((p) => p.name !== name);
}

// ---------------------------------------------------------------------------
// Props (union of both modes)
// ---------------------------------------------------------------------------

export interface IssueSearchProps {
  /** Called with the trimmed query after the debounce interval elapses. */
  onSearch?: (query: string) => void;
  /** Debounce delay in milliseconds. @default 300 */
  debounceMs?: number;
  /** Input placeholder text. @default 'Search issues…' */
  placeholder?: string;
  /** Optional CSS class applied to the wrapper element. */
  className?: string;

  /** The active organisation — presets are scoped per org. */
  orgId?: string;
  /** Controlled query string (preset mode). */
  query?: string;
  /** Controlled filter token (preset mode). */
  filter?: string;
  /** Current page number — applying a preset resets this to 1. */
  page?: number;
  /** Called whenever the query, filter, or page changes (preset mode). */
  onChange?: (query: string, filter: string, page: number) => void;
  /** Inject a custom storage for testing (defaults to window.localStorage). */
  storage?: Storage;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function IssueSearch({
  onSearch,
  debounceMs = 300,
  placeholder = 'Search issues…',
  className,
  orgId,
  query,
  filter,
  page,
  onChange,
  storage = localStorage,
}: IssueSearchProps) {
  // ── Preset-mode state ──────────────────────────────────────────────────────
  const [presets, setPresets] = useState<SearchPreset[]>(() =>
    orgId ? loadPresets(orgId, storage) : [],
  );
  const [saveName,  setSaveName ] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    setPresets(loadPresets(orgId, storage));
    setSaveName('');
    setSaveError(null);
  }, [orgId, storage]);

  useEffect(() => {
    if (!orgId) return;
    savePresets(orgId, presets, storage);
  }, [orgId, presets, storage]);

  // ── Debounce-mode state ─────────────────────────────────────────────────────
  const [value, setValue] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!onSearch) return;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      onSearch(value);
    }, debounceMs);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, [value, debounceMs, onSearch]);

  // ── Preset-mode handlers ────────────────────────────────────────────────────
  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange?.(e.target.value, filter ?? '', page ?? 1);
  };

  const handleFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChange?.(query ?? '', e.target.value, page ?? 1);
  };

  const handleSave = () => {
    const trimmed = saveName.trim();
    if (!orgId) return;
    if (trimmed === '') {
      setSaveError('Enter a name for this preset.');
      return;
    }
    if (presets.some((p) => p.name === trimmed)) {
      setSaveError(`A preset named "${trimmed}" already exists.`);
      return;
    }
    setPresets(addPreset(presets, { name: trimmed, query: query ?? '', filter: filter ?? '' }));
    setSaveName('');
    setSaveError(null);
  };

  const handleApply = (preset: SearchPreset) => {
    onChange?.(preset.query, preset.filter, 1);
  };

  const handleDelete = (name: string) => {
    setPresets((prev) => deletePreset(prev, name));
  };

  // ── Preset-mode render ─────────────────────────────────────────────────────
  if (onChange !== undefined) {
    return (
      <div data-testid="issue-search">
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <input
            data-testid="search-input"
            type="text"
            aria-label="Search issues"
            placeholder="Search issues…"
            value={query ?? ''}
            onChange={handleQueryChange}
          />

          <select
            data-testid="filter-select"
            aria-label="Filter by status"
            value={filter ?? ''}
            onChange={handleFilterChange}
          >
            <option value="">All</option>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="assigned">Assigned</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <input
            data-testid="preset-name-input"
            type="text"
            aria-label="Preset name"
            placeholder="Preset name…"
            value={saveName}
            onChange={(e) => {
              setSaveName(e.target.value);
              setSaveError(null);
            }}
          />
          <button data-testid="save-preset-btn" onClick={handleSave}>
            Save preset
          </button>
        </div>

        {saveError && (
          <p data-testid="save-error" role="alert" style={{ color: 'red' }}>
            {saveError}
          </p>
        )}

        {presets.length === 0 ? (
          <p data-testid="no-presets">No saved presets for this organisation.</p>
        ) : (
          <ul data-testid="preset-list">
            {presets.map((preset) => (
              <li key={preset.name} data-testid={`preset-item-${preset.name}`}>
                <span data-testid={`preset-label-${preset.name}`}>
                  {preset.name}
                </span>
                <button
                  data-testid={`apply-btn-${preset.name}`}
                  onClick={() => handleApply(preset)}
                  aria-label={`Apply preset ${preset.name}`}
                >
                  Apply
                </button>
                <button
                  data-testid={`delete-btn-${preset.name}`}
                  onClick={() => handleDelete(preset.name)}
                  aria-label={`Delete preset ${preset.name}`}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  // ── Debounce-mode render ────────────────────────────────────────────────────
  return (
    <div className={`issue-search${className ? ` ${className}` : ''}`}>
      <input
        type="search"
        aria-label="Search issues"
        className="issue-search__input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
      />
    </div>
  );
}

export default IssueSearch;
