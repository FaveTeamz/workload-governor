/**
 * IssueSearch
 *
 * Search bar with named preset support for repeated triage queries.
 *
 * Preset storage format (v1) in localStorage, keyed per organisation:
 *
 *   localStorage["issue-search-presets:<orgId>"] =
 *   {
 *     "version": 1,
 *     "orgId": "<orgId>",
 *     "presets": [
 *       { "name": "My preset", "query": "bug label:P1", "filter": "open" },
 *       ...
 *     ]
 *   }
 *
 * Rules:
 *   - Each organisation has its own independent preset list.
 *   - Applying a preset restores its query string and resets pagination to page 1.
 *   - Deleting a preset never alters the live query in the search bar.
 *   - Corrupt storage values are silently discarded so the UI always starts clean.
 */

import React, { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const PRESET_SCHEMA_VERSION = 1 as const;

// localStorage key for a given org.
export function storageKey(orgId: string): string {
  return `issue-search-presets:${orgId}`;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
  version: 1;
  orgId: string;
  presets: SearchPreset[];
}

// ---------------------------------------------------------------------------
// Pure helpers — no React, fully testable in isolation
// ---------------------------------------------------------------------------

/**
 * Validates an arbitrary value as a well-formed PresetStore.
 *
 * Returns `true` iff:
 *   - Non-null plain object.
 *   - `version` is exactly 1.
 *   - `orgId` is a non-empty string.
 *   - `presets` is an array where every entry has non-empty `name`, `query`,
 *     and `filter` strings.
 */
export function validatePresetStore(raw: unknown): raw is PresetStore {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;

  if (obj["version"] !== 1) return false;
  if (typeof obj["orgId"] !== "string" || obj["orgId"].trim() === "") return false;
  if (!Array.isArray(obj["presets"])) return false;

  for (const item of obj["presets"] as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
    const p = item as Record<string, unknown>;
    if (typeof p["name"] !== "string" || p["name"].trim() === "") return false;
    if (typeof p["query"] !== "string") return false;
    if (typeof p["filter"] !== "string") return false;
  }

  return true;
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

/**
 * Adds a new preset to the list for `orgId`.
 * No-ops silently if a preset with the same name already exists.
 * Returns the updated list (does NOT mutate the input).
 */
export function addPreset(
  existing: SearchPreset[],
  next: SearchPreset,
): SearchPreset[] {
  if (existing.some((p) => p.name === next.name)) return existing;
  return [...existing, next];
}

/**
 * Removes the preset with `name` from the list.
 * Returns the updated list (does NOT mutate the input).
 */
export function deletePreset(existing: SearchPreset[], name: string): SearchPreset[] {
  return existing.filter((p) => p.name !== name);
}

// ---------------------------------------------------------------------------
// React component
// ---------------------------------------------------------------------------

export interface IssueSearchProps {
  /** The active organisation — presets are scoped per org. */
  orgId: string;
  /** Initial query string (controlled from outside). */
  query: string;
  /** Initial filter token (controlled from outside). */
  filter: string;
  /** Current page number — applying a preset resets this to 1. */
  page: number;
  /** Called whenever the query, filter, or page changes. */
  onChange: (query: string, filter: string, page: number) => void;
  /** Inject a custom storage for testing (defaults to window.localStorage). */
  storage?: Storage;
}

export const IssueSearch: React.FC<IssueSearchProps> = ({
  orgId,
  query,
  filter,
  page,
  onChange,
  storage = localStorage,
}) => {
  const [presets, setPresets] = useState<SearchPreset[]>(() =>
    loadPresets(orgId, storage),
  );
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  // Reload presets whenever the org changes.
  useEffect(() => {
    setPresets(loadPresets(orgId, storage));
    setSaveName("");
    setSaveError(null);
  }, [orgId, storage]);

  // Persist to storage whenever the in-memory list changes.
  useEffect(() => {
    savePresets(orgId, presets, storage);
  }, [orgId, presets, storage]);

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange(e.target.value, filter, page);
  };

  const handleFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChange(query, e.target.value, page);
  };

  const handleSave = () => {
    const trimmed = saveName.trim();
    if (trimmed === "") {
      setSaveError("Enter a name for this preset.");
      return;
    }
    if (presets.some((p) => p.name === trimmed)) {
      setSaveError(`A preset named "${trimmed}" already exists.`);
      return;
    }
    const updated = addPreset(presets, { name: trimmed, query, filter });
    setPresets(updated);
    setSaveName("");
    setSaveError(null);
  };

  const handleApply = (preset: SearchPreset) => {
    // Restore query + filter and reset pagination to page 1.
    onChange(preset.query, preset.filter, 1);
  };

  const handleDelete = (name: string) => {
    // Remove the preset but leave the live query untouched.
    setPresets((prev) => deletePreset(prev, name));
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div data-testid="issue-search">
      {/* Search controls */}
      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.5rem" }}>
        <input
          data-testid="search-input"
          type="text"
          aria-label="Search issues"
          placeholder="Search issues…"
          value={query}
          onChange={handleQueryChange}
        />

        <select
          data-testid="filter-select"
          aria-label="Filter by status"
          value={filter}
          onChange={handleFilterChange}
        >
          <option value="">All</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
          <option value="assigned">Assigned</option>
        </select>
      </div>

      {/* Save-preset row */}
      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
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
        <p data-testid="save-error" role="alert" style={{ color: "red" }}>
          {saveError}
        </p>
      )}

      {/* Preset list */}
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
};

export default IssueSearch;
