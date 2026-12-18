import { useState, useCallback, useRef, useEffect } from 'react';

export interface ManualCopyState {
  /** The full value that could not be written to the clipboard. */
  value: string;
}

export interface UseCopyToClipboard {
  /** Copy `text` to the clipboard. Returns true on success, false on failure. */
  copy: (text: string) => Promise<boolean>;
  /** True for 2 seconds after a successful copy. */
  copied: boolean;
  /** Non-null when the last copy attempt failed. Clears on the next attempt. */
  error: Error | null;
  /** Non-null when clipboard access is unavailable or denied; holds the full value for manual selection. */
  manualCopy: ManualCopyState | null;
  /** Ref to attach to the selectable element used for manual copy. */
  manualCopyRef: React.RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  /** Clear the manual copy state. */
  clearManualCopy: () => void;
}

/**
 * Copies text to the clipboard using the async Clipboard API when available,
 * falling back to `document.execCommand('copy')` for environments that lack
 * it (e.g. non-secure contexts, older browsers).
 *
 * `copied` is set to `true` for exactly 2 seconds after a successful copy,
 * then reset automatically.
 */
export function useCopyToClipboard(): UseCopyToClipboard {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [manualCopy, setManualCopy] = useState<ManualCopyState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualCopyRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const lastValueRef = useRef<string | null>(null);

  const clearManualCopy = useCallback(() => {
    setManualCopy(null);
  }, []);

  // Clear manual copy state (and copied flag) whenever the copied value changes.
  useEffect(() => {
    if (lastValueRef.current !== null) {
      setManualCopy(null);
      setCopied(false);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    }
  }, [manualCopy?.value]);

  const copy = useCallback(async (text: string): Promise<boolean> => {
    // Clear any previous error, manual state and pending timer
    setError(null);
    setManualCopy(null);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    // Detect missing clipboard API up front and expose the value for manual selection.
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      lastValueRef.current = text;
      setManualCopy({ value: text });
      setCopied(false);
      return false;
    }

    try {
      // Modern async Clipboard API
      await navigator.clipboard.writeText(text);

      lastValueRef.current = text;
      setCopied(true);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
      return true;
    } catch (err) {
      const copyError = err instanceof Error ? err : new Error(String(err));
      setError(copyError);
      setCopied(false);
      // Denied permission or other rejection: expose the full value for manual selection.
      lastValueRef.current = text;
      setManualCopy({ value: text });
      return false;
    }
  }, []);

  return { copy, copied, error, manualCopy, manualCopyRef, clearManualCopy };
}


