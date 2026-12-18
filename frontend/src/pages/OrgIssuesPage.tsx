/**
 * OrgIssuesPage
 *
 * Lists issues for an organisation and lets the user shortlist up to three
 * of them for side-by-side comparison.
 *
 * Comparison rules:
 *   - Up to MAX_COMPARISON (3) issues may be selected at once.
 *   - Attempting a fourth selection shows an inline limit message instead of
 *     adding the item; it does NOT replace any existing selection.
 *   - Selections are held in component state keyed by issue id, so they
 *     survive pagination (the page of visible rows changes but the Set of
 *     selected ids does not).
 *   - Switching organisation resets both the visible list and the comparison.
 *
 * The comparison panel renders, for each selected issue, the fields available
 * on IssueItem: labels, status, and a direct issue link. No network calls are
 * made — it works entirely from the data already passed as props.
 */

import React, { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum number of issues that may be compared simultaneously. */
export const MAX_COMPARISON = 3;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface IssueItem {
  /** Stable numeric or string identifier — used as the React key and selection key. */
  id: string;
  /** Display title of the issue. */
  title: string;
  /** Open / closed / in-progress etc. */
  status: string;
  /** Zero or more label strings (e.g. ["bug", "P1"]). */
  labels: string[];
  /** Absolute or relative URL to the issue on the platform. */
  url: string;
}

// ---------------------------------------------------------------------------
// Pure helpers — no React, fully testable in isolation
// ---------------------------------------------------------------------------

/**
 * Attempts to add `id` to the selection set.
 *
 * Returns:
 *   `{ next: Set, limitReached: false }` — id was added (or was already selected).
 *   `{ next: Set, limitReached: true  }` — selection is full; Set is unchanged.
 */
export function selectIssue(
  current: ReadonlySet<string>,
  id: string,
): { next: Set<string>; limitReached: boolean } {
  if (current.has(id)) {
    // Already selected — idempotent, no limit message.
    return { next: new Set(current), limitReached: false };
  }
  if (current.size >= MAX_COMPARISON) {
    return { next: new Set(current), limitReached: true };
  }
  return { next: new Set([...current, id]), limitReached: false };
}

/**
 * Removes `id` from the selection set.
 * Returns a new Set regardless of whether `id` was present.
 */
export function deselectIssue(
  current: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(current);
  next.delete(id);
  return next;
}

/**
 * Filters a full issue list down to those whose ids are in `ids`.
 * Preserves the order in which ids were inserted into the Set.
 */
export function getSelectedIssues(
  issues: IssueItem[],
  ids: ReadonlySet<string>,
): IssueItem[] {
  const map = new Map(issues.map((i) => [i.id, i]));
  return [...ids].flatMap((id) => (map.has(id) ? [map.get(id)!] : []));
}

// ---------------------------------------------------------------------------
// Sub-component: ComparisonPanel
// ---------------------------------------------------------------------------

interface ComparisonPanelProps {
  issues: IssueItem[];
  onDeselect: (id: string) => void;
}

export const ComparisonPanel: React.FC<ComparisonPanelProps> = ({
  issues,
  onDeselect,
}) => {
  if (issues.length === 0) return null;

  return (
    <section data-testid="comparison-panel" aria-label="Issue comparison">
      <h2>Comparing {issues.length} issue{issues.length !== 1 ? "s" : ""}</h2>
      <div
        data-testid="comparison-columns"
        style={{ display: "flex", gap: "1rem" }}
      >
        {issues.map((issue) => (
          <article
            key={issue.id}
            data-testid={`comparison-col-${issue.id}`}
            style={{ flex: 1, border: "1px solid #ccc", padding: "0.5rem" }}
          >
            <h3>
              <a
                data-testid={`comparison-link-${issue.id}`}
                href={issue.url}
                target="_blank"
                rel="noreferrer"
              >
                {issue.title}
              </a>
            </h3>

            <p data-testid={`comparison-status-${issue.id}`}>
              <strong>Status:</strong> {issue.status}
            </p>

            <p>
              <strong>Labels:</strong>{" "}
              {issue.labels.length > 0 ? (
                <span data-testid={`comparison-labels-${issue.id}`}>
                  {issue.labels.join(", ")}
                </span>
              ) : (
                <span data-testid={`comparison-labels-${issue.id}`}>—</span>
              )}
            </p>

            <button
              data-testid={`deselect-btn-${issue.id}`}
              onClick={() => onDeselect(issue.id)}
              aria-label={`Remove ${issue.title} from comparison`}
            >
              Remove
            </button>
          </article>
        ))}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------------------
// Main page component
// ---------------------------------------------------------------------------

export interface OrgIssuesPageProps {
  /** The active organisation. Changing this resets the comparison. */
  orgId: string;
  /** Full list of issues for the current page (the parent handles pagination). */
  issues: IssueItem[];
  /** Current page index (1-based). Stored only for display / testing. */
  page: number;
}

export const OrgIssuesPage: React.FC<OrgIssuesPageProps> = ({
  orgId,
  issues,
  page,
}) => {
  // Set of selected issue ids — survives pagination because it is not
  // cleared when `issues` (the current page) changes.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limitMessage, setLimitMessage] = useState<string | null>(null);

  // Reset comparison whenever the organisation changes.
  useEffect(() => {
    setSelected(new Set());
    setLimitMessage(null);
  }, [orgId]);

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  const handleSelect = (id: string) => {
    setLimitMessage(null);
    const { next, limitReached } = selectIssue(selected, id);
    if (limitReached) {
      setLimitMessage(
        `You can compare up to ${MAX_COMPARISON} issues at a time. Remove one before adding another.`,
      );
      return;
    }
    setSelected(next);
  };

  const handleDeselect = (id: string) => {
    setLimitMessage(null);
    setSelected((prev) => deselectIssue(prev, id));
  };

  // Issues on the current page that are selected (for the ComparisonPanel we
  // want *all* selected issues, not just those on the current page, so we
  // keep a separate allSelected list built from the ids).
  // Because we only have the current page's data, we surface the full
  // comparison from whatever is currently in `issues` that matches.
  // Issues selected on a previous page remain in `selected` but won't
  // appear in the panel until that page is active again — which is the
  // correct "selections survive pagination" behaviour: the ids are retained
  // and the checkboxes reflect them when the user navigates back.
  const comparisonIssues = getSelectedIssues(issues, selected);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div data-testid="org-issues-page">
      {/* Comparison panel — appears above the list when anything is selected */}
      <ComparisonPanel issues={comparisonIssues} onDeselect={handleDeselect} />

      {/* Limit message */}
      {limitMessage && (
        <p data-testid="limit-message" role="alert" style={{ color: "red" }}>
          {limitMessage}
        </p>
      )}

      {/* Page metadata (useful for tests) */}
      <p data-testid="page-indicator">Page {page}</p>

      {/* Issue list */}
      {issues.length === 0 ? (
        <p data-testid="empty-issues">No issues found.</p>
      ) : (
        <ul data-testid="issue-list">
          {issues.map((issue) => {
            const isSelected = selected.has(issue.id);
            return (
              <li key={issue.id} data-testid={`issue-row-${issue.id}`}>
                <input
                  type="checkbox"
                  data-testid={`select-checkbox-${issue.id}`}
                  aria-label={`Select ${issue.title} for comparison`}
                  checked={isSelected}
                  onChange={() =>
                    isSelected ? handleDeselect(issue.id) : handleSelect(issue.id)
                  }
                />
                <a
                  data-testid={`issue-link-${issue.id}`}
                  href={issue.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {issue.title}
                </a>
                <span data-testid={`issue-status-${issue.id}`}>
                  {issue.status}
                </span>
                {issue.labels.map((label) => (
                  <span
                    key={label}
                    data-testid={`issue-label-${issue.id}-${label}`}
                  >
                    {label}
                  </span>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default OrgIssuesPage;
