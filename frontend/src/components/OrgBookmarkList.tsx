/**
 * OrgBookmarkList
 *
 * Renders the user's saved organisation bookmarks and provides
 * export / import so contributors can carry them between browsers.
 *
 * File format (v1) — only org identifiers, no wallet or settings data:
 *
 *   {
 *     "version": 1,
 *     "bookmarks": ["org-id-a", "org-id-b", ...]
 *   }
 *
 * Import rules:
 *   - The whole file is validated before any state mutation.
 *   - Duplicates (orgs already bookmarked) are skipped and counted.
 *   - Order of imported orgs is appended in the order they appear in the file.
 *   - Malformed input leaves existing bookmarks intact.
 */

import React, { useRef, useState } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OrgBookmark {
  /** Stable org identifier — the only field persisted in the export file. */
  id: string;
  /** Display name shown in the list (not exported). */
  name: string;
}

/** Shape of the versioned export file. */
export interface BookmarkExportFile {
  version: 1;
  bookmarks: string[];
}

/** Result returned by importBookmarks(). */
export interface ImportResult {
  added: string[];
  skipped: string[];
}

// ---------------------------------------------------------------------------
// Pure helpers — no React, fully testable in isolation
// ---------------------------------------------------------------------------

/** Current format version written on export. */
export const EXPORT_VERSION = 1 as const;

/**
 * Serialises the current bookmark list into the portable file format.
 * Only org `id` values are included — no names, wallet data, or settings.
 */
export function exportBookmarks(bookmarks: OrgBookmark[]): BookmarkExportFile {
  return {
    version: EXPORT_VERSION,
    bookmarks: bookmarks.map((b) => b.id),
  };
}

/**
 * Validates an arbitrary value as a well-formed BookmarkExportFile.
 *
 * Returns `true` iff:
 *   - It is a non-null object.
 *   - `version` is exactly the number 1.
 *   - `bookmarks` is an array of non-empty strings.
 *   - No extra wallet or settings keys are present (the file is a closed schema).
 */
export function validateExportFile(raw: unknown): raw is BookmarkExportFile {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;

  // Closed schema — only "version" and "bookmarks" are permitted.
  const allowedKeys = new Set(["version", "bookmarks"]);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return false;
    }
  }

  if (obj["version"] !== 1) {
    return false;
  }

  if (!Array.isArray(obj["bookmarks"])) {
    return false;
  }

  for (const item of obj["bookmarks"] as unknown[]) {
    if (typeof item !== "string" || item.trim() === "") {
      return false;
    }
  }

  return true;
}

/**
 * Merges imported org IDs into the existing bookmark list.
 *
 * - Validates `fileData` first; throws if it is malformed.
 * - Preserves the order of `existing` then appends new IDs in file order.
 * - Skips IDs already present in `existing`.
 * - Returns the merged list and a report of added / skipped IDs.
 */
export function importBookmarks(
  existing: OrgBookmark[],
  fileData: unknown,
  resolveName: (id: string) => string = (id) => id,
): { merged: OrgBookmark[]; result: ImportResult } {
  if (!validateExportFile(fileData)) {
    throw new Error("Invalid bookmark file: failed schema validation.");
  }

  const existingIds = new Set(existing.map((b) => b.id));
  const added: string[] = [];
  const skipped: string[] = [];
  const newEntries: OrgBookmark[] = [];

  for (const id of fileData.bookmarks) {
    if (existingIds.has(id)) {
      skipped.push(id);
    } else {
      existingIds.add(id);
      added.push(id);
      newEntries.push({ id, name: resolveName(id) });
    }
  }

  return {
    merged: [...existing, ...newEntries],
    result: { added, skipped },
  };
}

// ---------------------------------------------------------------------------
// React component
// ---------------------------------------------------------------------------

export interface OrgBookmarkListProps {
  /** Current bookmark list managed by the parent. */
  bookmarks: OrgBookmark[];
  /** Called when the list changes (import added entries). */
  onBookmarksChange: (next: OrgBookmark[]) => void;
  /**
   * Optional: resolve a human-readable name for an imported org ID.
   * Defaults to returning the ID itself.
   */
  resolveName?: (id: string) => string;
}

export const OrgBookmarkList: React.FC<OrgBookmarkListProps> = ({
  bookmarks,
  onBookmarksChange,
  resolveName = (id) => id,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  const handleExport = () => {
    const payload = exportBookmarks(bookmarks);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "org-bookmarks.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  // -------------------------------------------------------------------------
  // Import
  // -------------------------------------------------------------------------

  const handleImportClick = () => {
    setImportStatus(null);
    setImportError(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset the input value so the same file can be re-imported if needed.
    e.target.value = "";

    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const raw = JSON.parse(event.target?.result as string);
        const { merged, result } = importBookmarks(bookmarks, raw, resolveName);
        onBookmarksChange(merged);

        const parts: string[] = [];
        if (result.added.length > 0) {
          parts.push(`${result.added.length} org(s) added`);
        }
        if (result.skipped.length > 0) {
          parts.push(`${result.skipped.length} duplicate(s) skipped`);
        }
        setImportStatus(parts.length > 0 ? parts.join(", ") + "." : "Nothing new to import.");
        setImportError(null);
      } catch {
        setImportError(
          "Import failed: the file is not a valid org bookmark export.",
        );
        setImportStatus(null);
        // Existing bookmarks are NOT changed — the caller's state is untouched.
      }
    };
    reader.onerror = () => {
      setImportError("Import failed: could not read the file.");
      setImportStatus(null);
    };
    reader.readAsText(file);
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div data-testid="org-bookmark-list">
      {/* Toolbar */}
      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
        <button
          data-testid="export-btn"
          onClick={handleExport}
          disabled={bookmarks.length === 0}
          aria-label="Export org bookmarks"
        >
          Export bookmarks
        </button>

        <button
          data-testid="import-btn"
          onClick={handleImportClick}
          aria-label="Import org bookmarks"
        >
          Import bookmarks
        </button>

        {/* Hidden file picker */}
        <input
          ref={fileInputRef}
          data-testid="file-input"
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={handleFileChange}
        />
      </div>

      {/* Feedback messages */}
      {importStatus && (
        <p
          data-testid="import-status"
          role="status"
          style={{ color: "green" }}
        >
          {importStatus}
        </p>
      )}
      {importError && (
        <p
          data-testid="import-error"
          role="alert"
          style={{ color: "red" }}
        >
          {importError}
        </p>
      )}

      {/* Bookmark list */}
      {bookmarks.length === 0 ? (
        <p data-testid="empty-state">No organisations bookmarked yet.</p>
      ) : (
        <ul data-testid="bookmark-ul">
          {bookmarks.map((org) => (
            <li key={org.id} data-testid={`bookmark-item-${org.id}`}>
              {org.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default OrgBookmarkList;
