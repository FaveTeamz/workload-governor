/**
 * ShortcutHintBanner — closes #281 (first-visit tooltip requirement)
 *
 * Shown once after the user's first visit. Dismissed permanently via a button
 * or automatically after 8 seconds. Stores the dismissed state in localStorage.
 */
import { useState, useEffect } from "react";

import { ShortcutKeys } from "./ShortcutKeys";
import type { ShortcutHandler } from "../hooks/useKeyboardShortcuts";

const BANNER_STORAGE_KEY = "wg_shortcut_hint_dismissed";

interface Props {
  shortcut: ShortcutHandler;
  onShowHelp: () => void;
}

export function ShortcutHintBanner({ onShowHelp, shortcut }: Props) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // Only show on first visit (no prior dismissal).
    if (!localStorage.getItem(BANNER_STORAGE_KEY)) {
      setVisible(true);
      // Auto-dismiss after 8 seconds.
      const timer = setTimeout(() => dismiss(), 8000);
      return () => clearTimeout(timer);
    }
  }, []);

  function dismiss() {
    localStorage.setItem(BANNER_STORAGE_KEY, "1");
    setVisible(false);
  }

  if (!visible) return null;

  return (
    <div
      className="shortcut-banner"
      role="status"
      aria-live="polite"
      aria-label="Keyboard shortcuts hint"
    >
      <span className="shortcut-banner__text">
        Keyboard shortcuts <ShortcutKeys shortcut={shortcut} />
      </span>
      <button
        className="shortcut-banner__dismiss"
        onClick={dismiss}
        aria-label="Dismiss keyboard shortcut hint"
      >
        ✕
      </button>
      <button
        className="btn btn-ghost btn-sm"
        onClick={() => { dismiss(); onShowHelp(); }}
        aria-label="Show keyboard shortcuts"
      >
        Show
      </button>
    </div>
  );
}
