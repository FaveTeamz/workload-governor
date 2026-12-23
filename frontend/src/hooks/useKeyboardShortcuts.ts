import { useEffect } from 'react'

export interface ShortcutHandler {
  /** The key to listen for (e.g. '?', '/', 'Escape', 'n') */
  key: string
  primaryModifier?: boolean
  /** Human-readable description shown in the help modal */
  description: string
  /** Called when the shortcut fires */
  handler: () => void
}

export function primaryModifier(platform = typeof navigator === 'undefined' ? '' : navigator.platform) {
  if (/^(Mac|iPhone|iPad|iPod)/i.test(platform)) return 'Command'
  if (/^(Win|Linux|CrOS)/i.test(platform)) return 'Control'
  return undefined
}

/**
 * useKeyboardShortcuts
 *
 * Registers global keydown listeners for an array of shortcut definitions.
 * Shortcuts are intentionally suppressed when focus is inside a text input,
 * textarea, select, or any contenteditable element to avoid conflicts while typing.
 *
 * @param shortcuts - Array of shortcut definitions (key + handler).
 * @param enabled   - When false, all handlers are disabled (e.g. while a modal is
 *                    open and managing its own keyboard events). Defaults to true.
 */
export function useKeyboardShortcuts(
  shortcuts: ShortcutHandler[],
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return

    function handleKeyDown(e: KeyboardEvent) {
      // Ignore when the user is typing inside a form control or rich-text editor
      const target = e.target as HTMLElement
      const tagName = target?.tagName?.toLowerCase()
      if (
        tagName === 'input' ||
        tagName === 'textarea' ||
        tagName === 'select' ||
        target?.isContentEditable
      ) {
        return
      }

      if (e.altKey) return

      for (const shortcut of shortcuts) {
        const modifier = shortcut.primaryModifier ? primaryModifier() : undefined
        if (shortcut.primaryModifier && !modifier) continue
        if (e.ctrlKey !== (modifier === 'Control') || e.metaKey !== (modifier === 'Command')) continue
        if (e.key === shortcut.key) {
          e.preventDefault()
          shortcut.handler()
          return
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [shortcuts, enabled])
}
