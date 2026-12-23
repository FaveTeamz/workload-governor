import { useEffect, useMemo, useRef, useState } from 'react'
import { ShortcutKeys } from './ShortcutKeys'
import { Modal } from './Modal'
import type { ShortcutHandler } from '../hooks/useKeyboardShortcuts'

export interface KeyboardShortcutsModalProps {
  open: boolean
  onClose: () => void
  shortcuts: ShortcutHandler[]
}

const MODIFIER_ALIASES: Record<string, string[]> = {
  ctrl: ['ctrl', 'control'],
  shift: ['shift'],
  alt: ['alt', 'option'],
  meta: ['meta', 'cmd', 'command', 'win', 'super'],
}

/**
 * Normalizes a key combination string (e.g. "Ctrl+Shift+K") into a lowercase
 * searchable form that includes canonical modifier names and aliases.
 */
function normalizeKey(key: string): string {
  const parts = key
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)

  const expanded: string[] = []
  for (const part of parts) {
    const aliases = MODIFIER_ALIASES[part]
    if (aliases) {
      expanded.push(...aliases)
    } else if (part === 'esc') {
      expanded.push('esc', 'escape')
    } else {
      expanded.push(part)
    }
  }

  return expanded.join(' ')
}

function matchesQuery(shortcut: ShortcutHandler, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true

  const haystack = `${normalizeKey(shortcut.key)} ${shortcut.description.toLowerCase()}`
  return normalizedQuery
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term))
}

/**
 * KeyboardShortcutsModal
 *
 * Renders a help modal listing all registered keyboard shortcuts in a table.
 * Opened by pressing '?' anywhere in the app.
 */
export function KeyboardShortcutsModal({ open, onClose, shortcuts }: KeyboardShortcutsModalProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      // Focus the search input when the modal opens.
      const id = window.setTimeout(() => inputRef.current?.focus(), 0)
      return () => window.clearTimeout(id)
    }
    return undefined
  }, [open])

  const filtered = useMemo(
    () => shortcuts.filter((s) => matchesQuery(s, query)),
    [shortcuts, query],
  )

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // Suppress global shortcut handling while typing in the search input.
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      if (query) {
        setQuery('')
      } else {
        onClose()
      }
    }
  }

  const handleInputKeyUp = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
  }

  const handleInputKeyPress = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
  }

  const resetSearch = () => {
    setQuery('')
    inputRef.current?.focus()
  }

  return (
    <Modal open={open} title="Keyboard Shortcuts" onClose={onClose}>
      <div className="shortcuts-search">
        <input
          ref={inputRef}
          type="search"
          className="input shortcuts-search-input"
          aria-label="Search keyboard shortcuts"
          placeholder="Search by key or description…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          onKeyUp={handleInputKeyUp}
          onKeyPress={handleInputKeyPress}
          data-global-shortcuts-ignore="true"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="shortcuts-empty" role="status">
          <p>No shortcuts match “{query}”.</p>
          <button type="button" className="btn btn-secondary" onClick={resetSearch}>
            Clear search
          </button>
        </div>
      ) : (
        <table className="table shortcuts-table" aria-label="Keyboard shortcuts">
          <thead>
            <tr>
              <th scope="col">Key</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.key}>
                <td>
                  <ShortcutKeys shortcut={s} />
                </td>
                <td>{s.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
            </tr>
          </thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.key}>
                <td>
                  <kbd className="kbd">{s.key === 'Escape' ? 'Esc' : s.key}</kbd>
                </td>
                <td>{s.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  )
}