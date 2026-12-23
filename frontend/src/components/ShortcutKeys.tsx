import { primaryModifier, type ShortcutHandler } from '../hooks/useKeyboardShortcuts'

const spokenKeys: Record<string, string> = {
  '?': 'Question mark',
  '/': 'Slash',
  Escape: 'Escape',
}

export function ShortcutKeys({ shortcut }: { shortcut: ShortcutHandler }) {
  const modifier = shortcut.primaryModifier ? primaryModifier() : undefined
  if (shortcut.primaryModifier && !modifier) return null

  const key = shortcut.key
  return (
    <kbd className="shortcut-kbd">
      <span aria-hidden="true">
        {modifier && (modifier === 'Command' ? '⌘ + ' : 'Ctrl + ')}
        {key === 'Escape' ? 'Esc' : key}
      </span>
      <span className="sr-only">
        {modifier && `${modifier} plus `}{spokenKeys[key] ?? key}
      </span>
    </kbd>
  )
}
