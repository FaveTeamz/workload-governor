/**
 * English translations — the reference/default locale.
 * All other locale files must satisfy the Translations type derived here.
 */
export const en = {
  nav: {
    home:     'Home',
    activity: 'Activity',
  },
  dashboard: {
    title: 'WorkloadGovernor',
  },
  common: {
    connect_wallet: 'Connect Wallet',
    disconnect:     'Disconnect',
    language:       'Language',
  },
  keyboard_shortcuts: {
    title:              'Keyboard Shortcuts',
    search_placeholder: 'Search shortcuts by key or description',
    no_results:         'No shortcuts match your search',
    reset:              'Reset search',
  },
} as const

/** Structural type derived from the English source-of-truth. */
export type Translations = typeof en