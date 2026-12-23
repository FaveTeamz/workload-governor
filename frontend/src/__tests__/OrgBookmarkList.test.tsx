/**
 * Tests for OrgBookmarkList — export / import feature (closes #1448)
 *
 * Reproduction steps (manual):
 *   1. Open the app and bookmark several organisations.
 *   2. Click "Export bookmarks" — a JSON file is downloaded.
 *   3. Open the app in a different browser / profile (bookmarks absent).
 *   4. Click "Import bookmarks" and select the downloaded file.
 *   5. All previously bookmarked orgs appear in the list, in the original order.
 *
 * Malformed-input edge case:
 *   1. Create a file with content `{"version":1,"wallet":"0xdeadbeef"}`.
 *   2. Click "Import bookmarks" and select that file.
 *   3. An error message appears and the existing bookmark list is unchanged.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React, { useState } from "react";

import {
  exportBookmarks,
  validateExportFile,
  importBookmarks,
  OrgBookmarkList,
  OrgBookmark,
  BookmarkExportFile,
  EXPORT_VERSION,
} from "../components/OrgBookmarkList";

// ---------------------------------------------------------------------------
// Helper: controlled wrapper so we can verify state changes via the DOM
// ---------------------------------------------------------------------------

const Harness: React.FC<{ initial: OrgBookmark[] }> = ({ initial }) => {
  const [bookmarks, setBookmarks] = useState<OrgBookmark[]>(initial);
  return (
    <>
      <OrgBookmarkList
        bookmarks={bookmarks}
        onBookmarksChange={setBookmarks}
      />
      <ul data-testid="mirror">
        {bookmarks.map((b) => (
          <li key={b.id} data-testid={`mirror-${b.id}`}>
            {b.id}
          </li>
        ))}
      </ul>
    </>
  );
};

// Simulate a FileReader reading a JSON string.
function mockFileRead(content: string): File {
  return new File([content], "org-bookmarks.json", {
    type: "application/json",
  });
}

// ---------------------------------------------------------------------------
// Pure helper tests
// ---------------------------------------------------------------------------

describe("exportBookmarks", () => {
  it("produces a versioned file with only org IDs", () => {
    const bookmarks: OrgBookmark[] = [
      { id: "org-a", name: "Org Alpha" },
      { id: "org-b", name: "Org Beta" },
    ];
    const file = exportBookmarks(bookmarks);
    expect(file.version).toBe(EXPORT_VERSION);
    expect(file.bookmarks).toEqual(["org-a", "org-b"]);
    // No name, wallet, or settings keys
    expect(Object.keys(file)).toEqual(["version", "bookmarks"]);
  });

  it("preserves the original order", () => {
    const ids = ["z", "a", "m", "b"];
    const bookmarks = ids.map((id) => ({ id, name: id.toUpperCase() }));
    const file = exportBookmarks(bookmarks);
    expect(file.bookmarks).toEqual(ids);
  });

  it("produces an empty bookmarks array when list is empty", () => {
    const file = exportBookmarks([]);
    expect(file.bookmarks).toHaveLength(0);
  });
});

describe("validateExportFile", () => {
  it("accepts a well-formed file", () => {
    const good: BookmarkExportFile = { version: 1, bookmarks: ["a", "b"] };
    expect(validateExportFile(good)).toBe(true);
  });

  it("accepts a file with an empty bookmarks array", () => {
    expect(validateExportFile({ version: 1, bookmarks: [] })).toBe(true);
  });

  it("rejects when version is not 1", () => {
    expect(validateExportFile({ version: 2, bookmarks: [] })).toBe(false);
    expect(validateExportFile({ version: "1", bookmarks: [] })).toBe(false);
  });

  it("rejects when bookmarks is missing", () => {
    expect(validateExportFile({ version: 1 })).toBe(false);
  });

  it("rejects when bookmarks contains a non-string", () => {
    expect(validateExportFile({ version: 1, bookmarks: [42] })).toBe(false);
    expect(validateExportFile({ version: 1, bookmarks: [null] })).toBe(false);
  });

  it("rejects when bookmarks contains an empty string", () => {
    expect(validateExportFile({ version: 1, bookmarks: [""] })).toBe(false);
    expect(validateExportFile({ version: 1, bookmarks: ["  "] })).toBe(false);
  });

  it("rejects when extra keys are present (closed schema — no wallet or settings data)", () => {
    expect(
      validateExportFile({ version: 1, bookmarks: [], wallet: "0xdeadbeef" }),
    ).toBe(false);
    expect(
      validateExportFile({ version: 1, bookmarks: [], settings: {} }),
    ).toBe(false);
  });

  it("rejects null, arrays, and primitives", () => {
    expect(validateExportFile(null)).toBe(false);
    expect(validateExportFile(undefined)).toBe(false);
    expect(validateExportFile([])).toBe(false);
    expect(validateExportFile("string")).toBe(false);
    expect(validateExportFile(42)).toBe(false);
  });
});

describe("importBookmarks", () => {
  const existing: OrgBookmark[] = [
    { id: "org-a", name: "Org Alpha" },
    { id: "org-b", name: "Org Beta" },
  ];

  it("appends new orgs in file order after existing ones", () => {
    const file: BookmarkExportFile = {
      version: 1,
      bookmarks: ["org-c", "org-d"],
    };
    const { merged, result } = importBookmarks(existing, file);
    expect(merged.map((b) => b.id)).toEqual(["org-a", "org-b", "org-c", "org-d"]);
    expect(result.added).toEqual(["org-c", "org-d"]);
    expect(result.skipped).toEqual([]);
  });

  it("skips IDs already in the existing list and reports them", () => {
    const file: BookmarkExportFile = {
      version: 1,
      bookmarks: ["org-a", "org-c"],
    };
    const { merged, result } = importBookmarks(existing, file);
    expect(merged.map((b) => b.id)).toEqual(["org-a", "org-b", "org-c"]);
    expect(result.added).toEqual(["org-c"]);
    expect(result.skipped).toEqual(["org-a"]);
  });

  it("round-trips: export then import restores exact order", () => {
    const original: OrgBookmark[] = [
      { id: "x", name: "X" },
      { id: "y", name: "Y" },
      { id: "z", name: "Z" },
    ];
    const file = exportBookmarks(original);
    const { merged } = importBookmarks([], file);
    expect(merged.map((b) => b.id)).toEqual(["x", "y", "z"]);
  });

  it("throws and leaves existing unchanged when file is malformed", () => {
    const malformed = { version: 1, wallet: "0xdeadbeef" };
    expect(() => importBookmarks(existing, malformed)).toThrow();
    // Caller's existing reference is untouched
    expect(existing).toHaveLength(2);
  });

  it("throws on completely invalid input", () => {
    expect(() => importBookmarks(existing, null)).toThrow();
    expect(() => importBookmarks(existing, "not json")).toThrow();
    expect(() => importBookmarks(existing, 42)).toThrow();
  });

  it("uses the resolveName callback for new entries", () => {
    const resolve = (id: string) => `Display: ${id}`;
    const file: BookmarkExportFile = { version: 1, bookmarks: ["org-new"] };
    const { merged } = importBookmarks([], file, resolve);
    expect(merged[0].name).toBe("Display: org-new");
  });

  it("handles all-duplicate import without mutating existing list", () => {
    const file: BookmarkExportFile = {
      version: 1,
      bookmarks: ["org-a", "org-b"],
    };
    const { merged, result } = importBookmarks(existing, file);
    expect(merged).toHaveLength(2);
    expect(result.added).toHaveLength(0);
    expect(result.skipped).toEqual(["org-a", "org-b"]);
  });
});

// ---------------------------------------------------------------------------
// Component integration tests
// ---------------------------------------------------------------------------

describe("OrgBookmarkList component", () => {
  const seed: OrgBookmark[] = [
    { id: "acme", name: "ACME Corp" },
    { id: "beta", name: "Beta Inc" },
  ];

  it("renders the existing bookmark list", () => {
    render(<Harness initial={seed} />);
    expect(screen.getByTestId("bookmark-item-acme")).toBeInTheDocument();
    expect(screen.getByTestId("bookmark-item-beta")).toBeInTheDocument();
  });

  it("shows empty state when no bookmarks", () => {
    render(<Harness initial={[]} />);
    expect(screen.getByTestId("empty-state")).toBeInTheDocument();
  });

  it("export button is disabled when list is empty", () => {
    render(<Harness initial={[]} />);
    expect(screen.getByTestId("export-btn")).toBeDisabled();
  });

  it("export button is enabled when list has items", () => {
    render(<Harness initial={seed} />);
    expect(screen.getByTestId("export-btn")).not.toBeDisabled();
  });

  it("triggers file download on export click", () => {
    // jsdom does not implement createObjectURL / revokeObjectURL — define stubs.
    URL.createObjectURL = vi.fn().mockReturnValue("blob://test");
    URL.revokeObjectURL = vi.fn();

    // Intercept anchor.click() without replacing document.createElement entirely,
    // so other tests that follow still see a clean DOM environment.
    const origCreateElement = document.createElement.bind(document);
    const clickSpy = vi.fn();
    vi.spyOn(document, "createElement").mockImplementation((tag, ...args) => {
      const el = origCreateElement(tag, ...args);
      if (tag === "a") (el as HTMLAnchorElement).click = clickSpy;
      return el;
    });

    render(<Harness initial={seed} />);
    fireEvent.click(screen.getByTestId("export-btn"));

    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(clickSpy).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob://test");

    vi.restoreAllMocks();
  });

  it("imports new orgs from a valid file", async () => {
    const file: BookmarkExportFile = { version: 1, bookmarks: ["gamma"] };
    render(<Harness initial={seed} />);

    const input = screen.getByTestId("file-input");
    const mockFile = mockFileRead(JSON.stringify(file));
    Object.defineProperty(input, "files", { value: [mockFile] });
    fireEvent.change(input);

    await waitFor(() =>
      expect(screen.getByTestId("import-status")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("import-status").textContent).toContain("1 org(s) added");
    expect(screen.getByTestId("mirror-gamma")).toBeInTheDocument();
  });

  it("reports skipped duplicates during import", async () => {
    const file: BookmarkExportFile = { version: 1, bookmarks: ["acme", "new-org"] };
    render(<Harness initial={seed} />);

    const input = screen.getByTestId("file-input");
    Object.defineProperty(input, "files", {
      value: [mockFileRead(JSON.stringify(file))],
    });
    fireEvent.change(input);

    await waitFor(() =>
      expect(screen.getByTestId("import-status")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("import-status").textContent).toContain("1 org(s) added");
    expect(screen.getByTestId("import-status").textContent).toContain("1 duplicate(s) skipped");
  });

  it("shows an error and leaves bookmarks intact on malformed file", async () => {
    const badFile = JSON.stringify({ version: 1, wallet: "0xdeadbeef" });
    render(<Harness initial={seed} />);

    const input = screen.getByTestId("file-input");
    Object.defineProperty(input, "files", {
      value: [mockFileRead(badFile)],
    });
    fireEvent.change(input);

    await waitFor(() =>
      expect(screen.getByTestId("import-error")).toBeInTheDocument(),
    );
    // Original two bookmarks still present
    expect(screen.getByTestId("mirror-acme")).toBeInTheDocument();
    expect(screen.getByTestId("mirror-beta")).toBeInTheDocument();
    // No new items added
    expect(screen.queryByTestId("import-status")).not.toBeInTheDocument();
  });

  it("import preserves order: existing first, then new entries in file order", async () => {
    const file: BookmarkExportFile = { version: 1, bookmarks: ["z-org", "a-org"] };
    render(<Harness initial={seed} />);

    const input = screen.getByTestId("file-input");
    Object.defineProperty(input, "files", {
      value: [mockFileRead(JSON.stringify(file))],
    });
    fireEvent.change(input);

    await waitFor(() =>
      expect(screen.getByTestId("import-status")).toBeInTheDocument(),
    );

    const items = screen.getAllByTestId(/^mirror-/);
    const ids = items.map((el) => el.dataset.testid?.replace("mirror-", ""));
    expect(ids).toEqual(["acme", "beta", "z-org", "a-org"]);
  });
});
