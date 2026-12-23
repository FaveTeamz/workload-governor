/**
 * useRegistrationDraft
 *
 * Persists a partial RegisterOrgPage form to sessionStorage so a user can
 * return after navigating away and pick up where they left off.
 *
 * Scoping
 * -------
 * Each draft is stored under a key that encodes both the active Stellar
 * network (e.g. "TESTNET") and the connected wallet address (or "anonymous"
 * when no wallet is connected).  This prevents drafts crossing account or
 * network boundaries.
 *
 * Allowlist
 * ---------
 * Only public, non-secret fields are persisted:
 *   - orgId       (string)
 *   - maintainers (string[])
 *   - cap         (number)
 *
 * The admin API key, any signatures, and other secrets are explicitly
 * excluded and are never written to storage.
 */

export interface RegistrationDraft {
  orgId: string;
  maintainers: string[];
  cap: number;
}

/** Fields that are explicitly excluded from the draft (never persisted). */
export const DRAFT_EXCLUDED_FIELDS = ["apiKey", "keyInput", "signature"] as const;

const DRAFT_KEY_PREFIX = "wg_reg_draft";

/** Build the sessionStorage key for a given network + account combination. */
export function draftStorageKey(network: string, account: string): string {
  const safeNetwork = (network || "unknown").toUpperCase();
  const safeAccount = account || "anonymous";
  return `${DRAFT_KEY_PREFIX}:${safeNetwork}:${safeAccount}`;
}

/** Write a draft to sessionStorage. Silently swallows storage errors. */
export function saveDraft(
  network: string,
  account: string,
  draft: RegistrationDraft,
): void {
  try {
    const key = draftStorageKey(network, account);
    sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // sessionStorage unavailable or quota exceeded — treat as a no-op.
  }
}

/** Read the draft for the given scope. Returns null when none exists. */
export function loadDraft(
  network: string,
  account: string,
): RegistrationDraft | null {
  try {
    const key = draftStorageKey(network, account);
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as Record<string, unknown>).orgId !== "string" ||
      !Array.isArray((parsed as Record<string, unknown>).maintainers) ||
      typeof (parsed as Record<string, unknown>).cap !== "number"
    ) {
      return null;
    }
    return parsed as RegistrationDraft;
  } catch {
    return null;
  }
}

/** Remove the draft for the given scope. */
export function clearDraft(network: string, account: string): void {
  try {
    const key = draftStorageKey(network, account);
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}
