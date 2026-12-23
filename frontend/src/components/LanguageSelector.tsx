import './LanguageSelector.css'
import { useState, useEffect } from 'react'
import { i18n, SUPPORTED_LOCALES } from '../i18n'
import type { SupportedLocale } from '../i18n'

const LOCALE_LABELS: Record<SupportedLocale, string> = {
  en: 'English',
  fr: 'Français',
}

/**
 * A `<select>` that lets users switch the UI language.
 *
 * The selected locale is persisted to localStorage via `i18n.changeLanguage()`
 * and survives page reloads.
 */
export function LanguageSelector() {
  const [locale, setLocale] = useState<SupportedLocale>(i18n.locale)

  useEffect(() => {
    // Keep local state in sync when the locale changes elsewhere
    return i18n.subscribe(setLocale)
  }, [])

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value as SupportedLocale
    i18n.changeLanguage(next)
  }

  return (
    <div className="language-selector" lang={locale}>
      <label htmlFor="locale-select">{i18n.t.common.language}</label>
      <div className="language-selector__control">
        <span role="status" lang={locale} dir="auto">{LOCALE_LABELS[locale]}</span>
        <span aria-hidden="true">▾</span>
        <select id="locale-select" value={locale} onChange={handleChange}>
          {SUPPORTED_LOCALES.map(code => (
            <option key={code} value={code} lang={code} dir="auto">
              {LOCALE_LABELS[code]}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}
