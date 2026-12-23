/**
 * OrgBookmarkList
 *
 * Two cooperating capabilities live in this component:
 *
 * 1. Bookmark export / import (PR #1593) so contributors can carry their
 *    saved organisations between browsers.
 *
 *    File format (v1) — only org identifiers, no wallet or settings data:
 *
 *      { "version": 1, "bookmarks": ["org-id-a", "org-id-b"] }
 *
 *    Import rules:
 *      - The whole file is validated before any state mutation.
 *      - Duplicates (orgs already bookmarked) are skipped and counted.
 *      - Imported orgs are appended in the order they appear in the file.
 *      - Malformed input leaves existing bookmarks intact.
 *
 * 2. Per-wallet persisted ordering and pinning of the organisation list
 *    (drag-and-drop plus keyboard reorder, up to three pins, reset).
 *
 * The component accepts either prop set:
 *   - `orgs` / `walletAddress` / `onSelect` renders the persisted
 *     reorder/pin sidebar;
 *   - `bookmarks` / `onBookmarksChange` renders the parent-managed bookmark
 *     list that import updates.
 * The export/import toolbar is always rendered and operates on whichever
 * list is active.
 */

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useId,
  type DragEvent,
  type KeyboardEvent,
} from 'react'

// ─── Types ────────────────────────────────────────────────────────────────────

/** Legacy list item shape used by the persisted reorder/pin sidebar. */
export interface OrgItem {
  id: string
  label: string
}

/** Bookmark entry used by the export/import feature. */
export interface OrgBookmark {
  /** Stable org identifier — the only field persisted in the export file. */
  id: string
  /** Display name shown in the list (not exported). */
  name: string
}

/** Shape of the versioned export file. */
export interface BookmarkExportFile {
  version: typeof EXPORT_VERSION
  bookmarks: string[]
}

/** Result returned by importBookmarks(). */
export interface ImportResult {
  added: string[]
  skipped: string[]
}

export interface OrgBookmarkListProps {
  /** List of orgs to display (persisted reorder/pin mode). */
  orgs?: OrgItem[]
  /** Wallet address used to key the persisted order in localStorage. */
  walletAddress?: string | null
  /** Called when the user selects an org. */
  onSelect?: (org: OrgItem) => void
  /** Current bookmark list managed by the parent (export/import mode). */
  bookmarks?: OrgBookmark[]
  /** Called when the list changes (import added entries). */
  onBookmarksChange?: (next: OrgBookmark[]) => void
  /** Resolve a human-readable name for an imported org ID. */
  resolveName?: (id: string) => string
}

// ─── Export/import constants and pure helpers ────────────────────────────────

export const EXPORT_VERSION = 1

/** Serialises bookmarks into the versioned export file (org IDs only). */
export function exportBookmarks(bookmarks: OrgBookmark[]): BookmarkExportFile {
  return {
    version: EXPORT_VERSION,
    bookmarks: bookmarks.map((b) => b.id),
  }
}

/**
 * Validates an arbitrary value as a well-formed BookmarkExportFile.
 *
 * Returns `true` iff:
 *   - It is a non-null object.
 *   - `version` is exactly the number 1.
 *   - `bookmarks` is an array of non-empty strings.
 *   - No extra wallet or settings keys are present (closed schema).
 */
export function validateExportFile(raw: unknown): raw is BookmarkExportFile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>

  const allowedKeys = new Set(['version', 'bookmarks'])
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return false
  }
  if (obj['version'] !== EXPORT_VERSION) return false
  if (!Array.isArray(obj['bookmarks'])) return false
  for (const item of obj['bookmarks'] as unknown[]) {
    if (typeof item !== 'string' || item.trim() === '') return false
  }
  return true
}

/**
 * Merges imported org IDs into the existing bookmark list.
 *
 * - Validates `fileData` first; throws if it is malformed.
 * - Preserves the order of `existing`, then appends new IDs in file order.
 * - Skips IDs already present in `existing`.
 */
export function importBookmarks(
  existing: OrgBookmark[],
  fileData: unknown,
  resolveName: (id: string) => string = (id) => id,
): { merged: OrgBookmark[]; result: ImportResult } {
  if (!validateExportFile(fileData)) {
    throw new Error('Invalid bookmark file: failed schema validation.')
  }

  const existingIds = new Set(existing.map((b) => b.id))
  const added: string[] = []
  const skipped: string[] = []
  const newEntries: OrgBookmark[] = []

  for (const id of fileData.bookmarks) {
    if (existingIds.has(id)) {
      skipped.push(id)
    } else {
      existingIds.add(id)
      added.push(id)
      newEntries.push({ id, name: resolveName(id) })
    }
  }

  return {
    merged: [...existing, ...newEntries],
    result: { added, skipped },
  }
}

// ─── localStorage helpers (persisted reorder/pin mode) ───────────────────────

const PINNED_KEY = (wallet: string) => `wg:pinned:${wallet}`
const ORDER_KEY  = (wallet: string) => `wg:orgOrder:${wallet}`
const MAX_PINS   = 3

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage quota exceeded — silently ignore
  }
}

// ─── Sort helpers ─────────────────────────────────────────────────────────────

function applyOrder(orgs: OrgItem[], order: string[]): OrgItem[] {
  const orderMap = new Map(order.map((id, i) => [id, i]))
  return [...orgs].sort((a, b) => {
    const ai = orderMap.get(a.id) ?? orgs.findIndex(o => o.id === a.id)
    const bi = orderMap.get(b.id) ?? orgs.findIndex(o => o.id === b.id)
    return ai - bi
  })
}

function floatPinned(sorted: OrgItem[], pinned: Set<string>): OrgItem[] {
  const pinnedItems   = sorted.filter(o => pinned.has(o.id))
  const unpinnedItems = sorted.filter(o => !pinned.has(o.id))
  return [...pinnedItems, ...unpinnedItems]
}

// ─── OrgBookmarkList ─────────────────────────────────────────────────────────

export function OrgBookmarkList({
  orgs,
  walletAddress,
  onSelect,
  bookmarks,
  onBookmarksChange,
  resolveName = (id) => id,
}: OrgBookmarkListProps) {
  const storageKey = walletAddress ?? '__guest__'
  const sidebarMode = orgs !== undefined

  // ── Persisted order/pin state (sidebar mode) ──────────────────────────────
  const [order,   setOrder  ] = useState<string[]>(() => readJson(ORDER_KEY(storageKey), []))
  const [pinned,  setPinned ] = useState<Set<string>>(
    () => new Set(readJson<string[]>(PINNED_KEY(storageKey), []))
  )

  const sorted = orgs ? floatPinned(applyOrder(orgs, order), pinned) : []

  useEffect(() => { writeJson(ORDER_KEY(storageKey),  order)         }, [order,  storageKey])
  useEffect(() => { writeJson(PINNED_KEY(storageKey), [...pinned])   }, [pinned, storageKey])

  // ── DnD state ──────────────────────────────────────────────────────────────
  const dragId  = useRef<string | null>(null)
  const overId  = useRef<string | null>(null)

  const handleDragStart = useCallback((e: DragEvent<HTMLLIElement>, id: string) => {
    dragId.current = id
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
    ;(e.currentTarget as HTMLLIElement).classList.add('org-item--dragging')
  }, [])

  const handleDragOver = useCallback((e: DragEvent<HTMLLIElement>, id: string) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    overId.current = id
  }, [])

  const handleDrop = useCallback((e: DragEvent<HTMLLIElement>) => {
    e.preventDefault()
    const from = dragId.current
    const to   = overId.current
    if (!from || !to || from === to || !orgs) return

    setOrder(prev => {
      const ids = sorted.map(o => o.id)
      const current = ids.length ? ids : orgs.map(o => o.id)
      const base = [...new Set([...current, ...prev])]
        .filter(id => orgs.some(o => o.id === id))

      const fromIdx = base.indexOf(from)
      const toIdx   = base.indexOf(to)
      if (fromIdx === -1 || toIdx === -1) return prev

      const next = [...base]
      next.splice(fromIdx, 1)
      next.splice(toIdx, 0, from)
      return next
    })
    dragId.current = null
    overId.current = null
  }, [sorted, orgs])

  const handleDragEnd = useCallback((e: DragEvent<HTMLLIElement>) => {
    ;(e.currentTarget as HTMLLIElement).classList.remove('org-item--dragging')
    dragId.current = null
  }, [])

  // ── Keyboard reorder ───────────────────────────────────────────────────────
  const handleHandleKeyDown = useCallback((e: KeyboardEvent<HTMLSpanElement>, id: string) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()

    setOrder(prev => {
      const ids = sorted.map(o => o.id)
      const base = [...new Set([...ids, ...prev])].filter(id => orgs?.some(o => o.id === id) ?? false)
      const idx = base.indexOf(id)
      if (idx === -1) return prev

      const next = [...base]
      if (e.key === 'ArrowUp'   && idx > 0)              { [next[idx], next[idx - 1]] = [next[idx - 1], next[idx]] }
      if (e.key === 'ArrowDown' && idx < next.length - 1) { [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]] }
      return next
    })
  }, [sorted, orgs])

  // ── Pin toggle ─────────────────────────────────────────────────────────────
  const togglePin = useCallback((id: string) => {
    setPinned(prev => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else if (next.size < MAX_PINS) {
        next.add(id)
      }
      return next
    })
  }, [])

  const resetOrder = useCallback(() => {
    setOrder([])
    setPinned(new Set())
  }, [])

  // ── Export/import toolbar ──────────────────────────────────────────────────
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [importError,  setImportError ] = useState<string | null>(null)

  /** Bookmark view of whichever list is active. */
  const activeBookmarks: OrgBookmark[] = sidebarMode
    ? (orgs ?? []).map(o => ({ id: o.id, name: o.label }))
    : (bookmarks ?? [])

  const handleExport = () => {
    const payload = exportBookmarks(activeBookmarks)
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'org-bookmarks.json'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const handleImportClick = () => {
    setImportStatus(null)
    setImportError(null)
    fileInputRef.current?.click()
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset the input value so the same file can be re-imported if needed.
    e.target.value = ''

    if (!file) return

    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const raw = JSON.parse(event.target?.result as string)
        const { merged, result } = importBookmarks(activeBookmarks, raw, resolveName)
        onBookmarksChange?.(merged)

        const parts: string[] = []
        if (result.added.length > 0) {
          parts.push(`${result.added.length} org(s) added`)
        }
        if (result.skipped.length > 0) {
          parts.push(`${result.skipped.length} duplicate(s) skipped`)
        }
        setImportStatus(parts.length > 0 ? parts.join(', ') + '.' : 'Nothing new to import.')
        setImportError(null)
      } catch {
        setImportError('Import failed: the file is not a valid org bookmark export.')
        setImportStatus(null)
        // Existing bookmarks are NOT changed — the caller's state is untouched.
      }
    }
    reader.onerror = () => {
      setImportError('Import failed: could not read the file.')
      setImportStatus(null)
    }
    reader.readAsText(file)
  }

  const headingId = useId()

  // ── Bookmark-mode render ───────────────────────────────────────────────────
  if (!sidebarMode) {
    const list = bookmarks ?? []
    return (
      <div data-testid="org-bookmark-list">
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <button
            data-testid="export-btn"
            onClick={handleExport}
            disabled={list.length === 0}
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

          <input
            ref={fileInputRef}
            data-testid="file-input"
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
        </div>

        {importStatus && (
          <p data-testid="import-status" role="status" style={{ color: 'green' }}>
            {importStatus}
          </p>
        )}
        {importError && (
          <p data-testid="import-error" role="alert" style={{ color: 'red' }}>
            {importError}
          </p>
        )}

        {list.length === 0 ? (
          <p data-testid="empty-state">No organisations bookmarked yet.</p>
        ) : (
          <ul data-testid="bookmark-ul">
            {list.map((org) => (
              <li key={org.id} data-testid={`bookmark-item-${org.id}`}>
                {org.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  // ── Sidebar-mode render ─────────────────────────────────────────────────────
  return (
    <nav className="org-sidebar" aria-labelledby={headingId}>
      <div className="org-sidebar__header">
        <h2 className="org-sidebar__heading" id={headingId}>Organisations</h2>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            data-testid="export-btn"
            onClick={handleExport}
            disabled={activeBookmarks.length === 0}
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
          <input
            ref={fileInputRef}
            data-testid="file-input"
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
        </div>
      </div>

      {importStatus && (
        <p data-testid="import-status" role="status" style={{ color: 'green' }}>
          {importStatus}
        </p>
      )}
      {importError && (
        <p data-testid="import-error" role="alert" style={{ color: 'red' }}>
          {importError}
        </p>
      )}

      <ul
        className="org-list"
        role="listbox"
        aria-label="Organisation bookmarks"
      >
        {sorted.map((org) => {
          const isPinned  = pinned.has(org.id)
          const atPinCap  = !isPinned && pinned.size >= MAX_PINS

          return (
            <li
              key={org.id}
              className={`org-list__item${isPinned ? ' org-list__item--pinned' : ''}`}
              draggable
              onDragStart={(e) => handleDragStart(e, org.id)}
              onDragOver={(e)  => handleDragOver(e, org.id)}
              onDrop={handleDrop}
              onDragEnd={handleDragEnd}
              role="option"
              aria-selected={false}
            >
              {/* Drag handle */}
              <span
                className="org-item__handle"
                aria-label={`Drag to reorder ${org.label}. Use arrow keys to move.`}
                tabIndex={0}
                role="button"
                onKeyDown={(e) => handleHandleKeyDown(e, org.id)}
                aria-describedby={`org-handle-hint`}
              >
                ⠿
              </span>

              {/* Org label button */}
              <button
                className="org-item__label"
                onClick={() => onSelect?.(org)}
                aria-label={`Open ${org.label}`}
              >
                {org.label}
              </button>

              {/* Pin / star toggle */}
              <button
                className={`org-item__pin${isPinned ? ' org-item__pin--active' : ''}`}
                onClick={() => togglePin(org.id)}
                aria-label={isPinned
                  ? `Unpin ${org.label}`
                  : atPinCap
                    ? `Cannot pin ${org.label}: maximum ${MAX_PINS} pinned orgs reached`
                    : `Pin ${org.label}`
                }
                aria-pressed={isPinned}
                disabled={atPinCap}
                title={isPinned ? 'Pinned' : atPinCap ? 'Pin limit reached (3)' : 'Pin to top'}
              >
                ★
              </button>
            </li>
          )
        })}
      </ul>

      {/* Visually-hidden hint for screen readers about keyboard reorder */}
      <span id="org-handle-hint" className="sr-only">
        Use arrow keys to move this organisation up or down the list.
      </span>

      {/* Footer: Reset order */}
      <div className="org-sidebar__footer">
        <button
          className="btn btn-ghost btn-sm org-sidebar__reset"
          onClick={resetOrder}
          aria-label="Reset organisation order and pins to defaults"
        >
          Reset order
        </button>
      </div>
    </nav>
  )
}

export default OrgBookmarkList
