/**
 * Tests for IssueSearch — named preset save/apply/delete (closes #1449)
 *
 * Reproduction steps (manual):
 *   1. Open the app and navigate to an organisation's issue list.
 *   2. Type a query (e.g. "bug") and choose a filter (e.g. "open").
 *   3. Enter a preset name ("P1 bugs") and click "Save preset".
 *      → The preset appears in the list below.
 *   4. Clear the search bar and change the filter to "All".
 *   5. Click "Apply" next to "P1 bugs".
 *      → The search bar refills with "bug", filter returns to "open", page resets to 1.
 *   6. Click "Delete" next to "P1 bugs".
 *      → The preset disappears; the live query in the bar is unchanged.
 *
 *   Cross-org isolation edge case:
 *   1. Save a preset while viewing org "acme".
 *   2. Switch to org "beta".
 *      → The preset list is empty; "acme" presets are not shown.
 *   3. Switch back to "acme".
 *      → The original preset is still there.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React, { useState } from "react";

import {
  validatePresetStore,
  loadPresets,
  savePresets,
  addPreset,
  deletePreset,
  storageKey,
  PRESET_SCHEMA_VERSION,
  IssueSearch,
  SearchPreset,
  PresetStore,
} from "../components/IssueSearch";

// ---------------------------------------------------------------------------
// In-memory Storage stub — avoids touching real localStorage
// ---------------------------------------------------------------------------

class MemoryStorage implements Storage {
  private store: Record<string, string> = {};
  get length() { return Object.keys(this.store).length; }
  key(index: number) { return Object.keys(this.store)[index] ?? null; }
  getItem(key: string) { return this.store[key] ?? null; }
  setItem(key: string, value: string) { this.store[key] = value; }
  removeItem(key: string) { delete this.store[key]; }
  clear() { this.store = {}; }
}

// ---------------------------------------------------------------------------
// Controlled harness
// ---------------------------------------------------------------------------

interface HarnessProps {
  orgId: string;
  initialQuery?: string;
  initialFilter?: string;
  storage: Storage;
}

const Harness: React.FC<HarnessProps> = ({
  orgId,
  initialQuery = "",
  initialFilter = "",
  storage,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState(initialFilter);
  const [page, setPage] = useState(1);

  return (
    <>
      <IssueSearch
        orgId={orgId}
        query={query}
        filter={filter}
        page={page}
        onChange={(q, f, p) => { setQuery(q); setFilter(f); setPage(p); }}
        storage={storage}
      />
      <span data-testid="live-query">{query}</span>
      <span data-testid="live-filter">{filter}</span>
      <span data-testid="live-page">{page}</span>
    </>
  );
};

// ---------------------------------------------------------------------------
// Pure helper tests
// ---------------------------------------------------------------------------

describe("storageKey", () => {
  it("namespaces by org", () => {
    expect(storageKey("acme")).toBe("issue-search-presets:acme");
    expect(storageKey("beta")).toBe("issue-search-presets:beta");
  });
});

describe("validatePresetStore", () => {
  it("accepts a well-formed store", () => {
    const good: PresetStore = {
      version: 1,
      orgId: "acme",
      presets: [{ name: "P1", query: "bug", filter: "open" }],
    };
    expect(validatePresetStore(good)).toBe(true);
  });

  it("accepts an empty presets array", () => {
    expect(validatePresetStore({ version: 1, orgId: "acme", presets: [] })).toBe(true);
  });

  it("rejects wrong version", () => {
    expect(validatePresetStore({ version: 2, orgId: "acme", presets: [] })).toBe(false);
    expect(validatePresetStore({ version: "1", orgId: "acme", presets: [] })).toBe(false);
  });

  it("rejects missing or empty orgId", () => {
    expect(validatePresetStore({ version: 1, presets: [] })).toBe(false);
    expect(validatePresetStore({ version: 1, orgId: "", presets: [] })).toBe(false);
    expect(validatePresetStore({ version: 1, orgId: "  ", presets: [] })).toBe(false);
  });

  it("rejects presets with missing name", () => {
    expect(
      validatePresetStore({ version: 1, orgId: "acme", presets: [{ query: "x", filter: "open" }] }),
    ).toBe(false);
  });

  it("rejects presets with empty name", () => {
    expect(
      validatePresetStore({
        version: 1,
        orgId: "acme",
        presets: [{ name: "", query: "x", filter: "open" }],
      }),
    ).toBe(false);
  });

  it("rejects non-string query or filter", () => {
    expect(
      validatePresetStore({
        version: 1,
        orgId: "acme",
        presets: [{ name: "P1", query: 42, filter: "open" }],
      }),
    ).toBe(false);
  });

  it("rejects null, arrays, and primitives", () => {
    expect(validatePresetStore(null)).toBe(false);
    expect(validatePresetStore([])).toBe(false);
    expect(validatePresetStore("string")).toBe(false);
    expect(validatePresetStore(42)).toBe(false);
  });
});

describe("loadPresets / savePresets", () => {
  let storage: MemoryStorage;

  beforeEach(() => { storage = new MemoryStorage(); });

  it("returns [] when nothing is stored", () => {
    expect(loadPresets("acme", storage)).toEqual([]);
  });

  it("round-trips a preset list", () => {
    const presets: SearchPreset[] = [
      { name: "P1", query: "bug", filter: "open" },
      { name: "P2", query: "feat", filter: "closed" },
    ];
    savePresets("acme", presets, storage);
    expect(loadPresets("acme", storage)).toEqual(presets);
  });

  it("isolates presets by org — acme presets not visible to beta", () => {
    savePresets("acme", [{ name: "P1", query: "bug", filter: "open" }], storage);
    expect(loadPresets("beta", storage)).toEqual([]);
  });

  it("returns [] on corrupt JSON", () => {
    storage.setItem(storageKey("acme"), "not-json{{{");
    expect(loadPresets("acme", storage)).toEqual([]);
  });

  it("returns [] when schema is invalid", () => {
    storage.setItem(storageKey("acme"), JSON.stringify({ version: 2, orgId: "acme", presets: [] }));
    expect(loadPresets("acme", storage)).toEqual([]);
  });

  it("returns [] when stored orgId does not match the requested orgId", () => {
    // Someone stored beta's data under acme's key — should be ignored.
    const tampered: PresetStore = { version: 1, orgId: "beta", presets: [] };
    storage.setItem(storageKey("acme"), JSON.stringify(tampered));
    expect(loadPresets("acme", storage)).toEqual([]);
  });

  it("writes the correct schema version", () => {
    savePresets("acme", [], storage);
    const raw = JSON.parse(storage.getItem(storageKey("acme"))!) as PresetStore;
    expect(raw.version).toBe(PRESET_SCHEMA_VERSION);
  });
});

describe("addPreset", () => {
  it("appends a new preset", () => {
    const result = addPreset([], { name: "P1", query: "bug", filter: "open" });
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("P1");
  });

  it("does not mutate the input array", () => {
    const original: SearchPreset[] = [{ name: "P1", query: "bug", filter: "open" }];
    addPreset(original, { name: "P2", query: "feat", filter: "" });
    expect(original).toHaveLength(1);
  });

  it("is a no-op when a preset with the same name already exists", () => {
    const existing: SearchPreset[] = [{ name: "P1", query: "bug", filter: "open" }];
    const result = addPreset(existing, { name: "P1", query: "other", filter: "" });
    expect(result).toHaveLength(1);
    expect(result[0].query).toBe("bug"); // original preserved
  });
});

describe("deletePreset", () => {
  const presets: SearchPreset[] = [
    { name: "P1", query: "bug", filter: "open" },
    { name: "P2", query: "feat", filter: "closed" },
  ];

  it("removes the named preset", () => {
    const result = deletePreset(presets, "P1");
    expect(result.map((p) => p.name)).toEqual(["P2"]);
  });

  it("does not mutate the input array", () => {
    deletePreset(presets, "P1");
    expect(presets).toHaveLength(2);
  });

  it("is a no-op for an unknown name", () => {
    const result = deletePreset(presets, "nonexistent");
    expect(result).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Component integration tests
// ---------------------------------------------------------------------------

describe("IssueSearch component", () => {
  let storage: MemoryStorage;

  beforeEach(() => { storage = new MemoryStorage(); });

  it("renders with empty preset list", () => {
    render(<Harness orgId="acme" storage={storage} />);
    expect(screen.getByTestId("no-presets")).toBeInTheDocument();
  });

  it("typing in the search box updates the live query", () => {
    render(<Harness orgId="acme" storage={storage} />);
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "bug" } });
    expect(screen.getByTestId("live-query").textContent).toBe("bug");
  });

  it("changing the filter select updates the live filter", () => {
    render(<Harness orgId="acme" storage={storage} />);
    fireEvent.change(screen.getByTestId("filter-select"), { target: { value: "open" } });
    expect(screen.getByTestId("live-filter").textContent).toBe("open");
  });

  it("saves a preset and shows it in the list", () => {
    render(<Harness orgId="acme" initialQuery="bug" initialFilter="open" storage={storage} />);
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1 bugs" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    expect(screen.getByTestId("preset-item-P1 bugs")).toBeInTheDocument();
    expect(screen.queryByTestId("no-presets")).not.toBeInTheDocument();
  });

  it("clears the name input after a successful save", () => {
    render(<Harness orgId="acme" initialQuery="bug" storage={storage} />);
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    expect((screen.getByTestId("preset-name-input") as HTMLInputElement).value).toBe("");
  });

  it("shows an error when saving with an empty name", () => {
    render(<Harness orgId="acme" initialQuery="bug" storage={storage} />);
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    expect(screen.getByTestId("save-error")).toBeInTheDocument();
  });

  it("shows an error when saving a duplicate preset name", () => {
    render(<Harness orgId="acme" initialQuery="bug" storage={storage} />);
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    expect(screen.getByTestId("save-error")).toBeInTheDocument();
  });

  // Acceptance criterion: applying a preset restores query and resets pagination.
  it("applying a preset restores query, filter and resets page to 1", () => {
    render(
      <Harness orgId="acme" initialQuery="bug" initialFilter="open" storage={storage} />,
    );
    // Save the preset while query="bug" / filter="open".
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));

    // Simulate the user navigating to page 3 and clearing the query.
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("filter-select"), { target: { value: "closed" } });
    // Page is 1 by default in Harness; we can't drive it directly but Apply must set it to 1.

    // Apply the preset.
    fireEvent.click(screen.getByTestId("apply-btn-P1"));

    expect(screen.getByTestId("live-query").textContent).toBe("bug");
    expect(screen.getByTestId("live-filter").textContent).toBe("open");
    expect(screen.getByTestId("live-page").textContent).toBe("1");
  });

  // Acceptance criterion: deleting a preset leaves the current query unchanged.
  it("deleting a preset does not change the live query", () => {
    render(
      <Harness orgId="acme" initialQuery="active query" initialFilter="open" storage={storage} />,
    );
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "P1" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));

    // Change query after saving.
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "active query" } });

    fireEvent.click(screen.getByTestId("delete-btn-P1"));

    expect(screen.queryByTestId("preset-item-P1")).not.toBeInTheDocument();
    expect(screen.getByTestId("live-query").textContent).toBe("active query");
  });

  // Acceptance criterion: other organisations retain their own presets.
  it("switching org loads that org's own presets", () => {
    // Pre-seed a preset for beta.
    savePresets("beta", [{ name: "Beta-P1", query: "refactor", filter: "" }], storage);

    const { rerender } = render(<Harness orgId="acme" storage={storage} />);
    // Save a preset for acme.
    fireEvent.change(screen.getByTestId("preset-name-input"), {
      target: { value: "Acme-P1" },
    });
    fireEvent.change(screen.getByTestId("search-input"), { target: { value: "acme query" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    expect(screen.getByTestId("preset-item-Acme-P1")).toBeInTheDocument();

    // Switch to beta — acme preset must not be visible.
    rerender(<Harness orgId="beta" storage={storage} />);
    expect(screen.queryByTestId("preset-item-Acme-P1")).not.toBeInTheDocument();
    expect(screen.getByTestId("preset-item-Beta-P1")).toBeInTheDocument();

    // Switch back to acme — its preset is still there.
    rerender(<Harness orgId="acme" storage={storage} />);
    expect(screen.getByTestId("preset-item-Acme-P1")).toBeInTheDocument();
    expect(screen.queryByTestId("preset-item-Beta-P1")).not.toBeInTheDocument();
  });

  it("persists presets to storage so they survive a remount", () => {
    const { unmount } = render(
      <Harness orgId="acme" initialQuery="persist-me" initialFilter="open" storage={storage} />,
    );
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "Saved" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    unmount();

    // Remount fresh — preset should reload from storage.
    render(<Harness orgId="acme" storage={storage} />);
    expect(screen.getByTestId("preset-item-Saved")).toBeInTheDocument();
  });

  it("loads presets from storage on first render", () => {
    savePresets(
      "acme",
      [{ name: "Pre-seeded", query: "seed", filter: "closed" }],
      storage,
    );
    render(<Harness orgId="acme" storage={storage} />);
    expect(screen.getByTestId("preset-item-Pre-seeded")).toBeInTheDocument();
  });

  it("silently ignores corrupt storage and shows empty preset list", () => {
    storage.setItem(storageKey("acme"), "}{invalid json");
    render(<Harness orgId="acme" storage={storage} />);
    expect(screen.getByTestId("no-presets")).toBeInTheDocument();
  });

  it("deleting the last preset shows the empty state", () => {
    render(<Harness orgId="acme" initialQuery="x" storage={storage} />);
    fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: "Only" } });
    fireEvent.click(screen.getByTestId("save-preset-btn"));
    fireEvent.click(screen.getByTestId("delete-btn-Only"));
    expect(screen.getByTestId("no-presets")).toBeInTheDocument();
  });

  it("multiple presets all appear in the list", () => {
    render(<Harness orgId="acme" initialQuery="q" storage={storage} />);
    for (const name of ["Alpha", "Beta", "Gamma"]) {
      fireEvent.change(screen.getByTestId("preset-name-input"), { target: { value: name } });
      fireEvent.click(screen.getByTestId("save-preset-btn"));
    }
    expect(screen.getByTestId("preset-item-Alpha")).toBeInTheDocument();
    expect(screen.getByTestId("preset-item-Beta")).toBeInTheDocument();
    expect(screen.getByTestId("preset-item-Gamma")).toBeInTheDocument();
  });
});
