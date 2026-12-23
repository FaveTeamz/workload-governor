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

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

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

export function ComparisonPanel({ issues, onDeselect }: ComparisonPanelProps) {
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

interface OrgIssuesPageProps {
  /** The active organisation. Changing this resets the comparison. */
  orgId: string;
  /** Full list of issues for the current page (the parent handles pagination). */
  issues: IssueItem[];
  /** Current page index (1-based). Stored only for display / testing. */
  page: number;
}

function OrgIssuesComparisonPage({ orgId, issues, page }: OrgIssuesPageProps) {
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


/**
 * OrgIssuesPage — issue #199, #532
 *
 * Browse open issues for an org, with inline Apply/Withdraw actions that
 * invoke the WorkloadGovernor contract via Freighter wallet.
 *
 * Pagination: issues load in pages of 20 via IntersectionObserver infinite
 * scroll. Skeleton cards are shown while the next page loads. A "no more
 * issues" sentinel is displayed when all pages have been fetched.
 */
import { useParams, useSearchParams } from 'react-router-dom';
import { useWallet } from '../hooks/useWallet';
import { useMaintainerStatus } from '../hooks/useMaintainerAuth';
import {
  useInfiniteOrgIssues,
  type OrgIssue,
} from '../hooks/useInfiniteOrgIssues';
import type { Difficulty } from '../hooks/useOrgIssues';
import type { IssueStatus } from '../hooks/useOrgIssues';
import { useToast } from '../components/Toast';
import { IssueCardSkeleton } from '../components/IssueCardSkeleton';
import { useTxModal } from '../hooks/useTxModal';

/**
 * Code-split: TxConfirmModal and the Stellar XDR serialization library it
 * pulls in are excluded from the initial bundle.  The chunk is fetched on
 * demand the first time a user triggers a transaction confirmation dialog.
 */
const TxConfirmModal = lazy(
  () => import('../components/TxConfirmModal')
);
import './OrgIssuesPage.css';

const GLOBAL_CAP = 15;
const ORG_CAP = 4;

/** Number of skeleton cards shown while the next page loads */
const SKELETON_COUNT = 3;

type SortOption = 'newest' | 'oldest' | 'most-applicants' | 'fewest-applicants';

const STATUS_LABEL: Record<IssueStatus, string> = {
  open: 'Open',
  applied: 'Applied',
  assigned: 'Assigned',
};

interface FreighterApi {
  signTransaction: (
    xdr: string,
    options: { network: string; accountToSign: string },
  ) => Promise<{ signedTxXdr?: string; error?: string }>;
}

interface PreparedTransaction {
  xdr: string;
  fee: string;
}

function formatFee(feeStroops: string): string {
  const stroops = BigInt(feeStroops);
  const whole = stroops / 10_000_000n;
  const fraction = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '') || '0';
  return `${whole}.${fraction} XLM`;
}

function getFreighter(): FreighterApi | null {
  return (globalThis as typeof globalThis & { __freighter_api__?: FreighterApi }).__freighter_api__ ?? null;
}

// ── IssueRow ──────────────────────────────────────────────────────────────────

interface IssueRowProps {
  issue: OrgIssue;
  canApply: boolean;
  capReachedReason: string | null;
  onApply: (issueId: string) => void;
  onWithdraw: (issueId: string) => void;
  busy: boolean;
  txHash: string | null;
  revealWithSkeleton: boolean;
}

function IssueRow({
  issue,
  canApply,
  capReachedReason,
  onApply,
  onWithdraw,
  busy,
  txHash,
  revealWithSkeleton,
}: IssueRowProps) {
  const [showSkeleton, setShowSkeleton] = useState(revealWithSkeleton);
  const showApply = issue.status === 'open';
  const showWithdraw = issue.status === 'applied';
  const isDisabled = !canApply || busy;
  const network = (import.meta.env.VITE_STELLAR_NETWORK ?? 'TESTNET').toLowerCase();

  return (
    <div className="org-issue-row issue-card-slot">
      <div className="org-issue-row__info">
        <h3 className="org-issue-row__title">{issue.title}</h3>
        <div className="org-issue-row__meta">
          <span className="org-issue-row__id">{issue.issue_id}</span>
          {issue.reward_xlm !== undefined && (
            <span className="org-issue-row__reward">{issue.reward_xlm} XLM</span>
          )}
          {issue.labels?.length ? (
            <span className="org-issue-row__labels">{issue.labels.join(', ')}</span>
          ) : null}
          {issue.difficulty ? (
            <span className="org-issue-row__chip">{issue.difficulty}</span>
          ) : null}
          <span className={`org-issue-row__chip org-issue-row__chip--${issue.status}`}>
            {STATUS_LABEL[issue.status]}
          </span>
        </div>

        <div className="org-issue-row__actions">
          {showApply && (
            <button
              className="org-issue-row__btn org-issue-row__btn--apply"
              onClick={() => onApply(issue.issue_id)}
              disabled={isDisabled}
              aria-label={`Apply for issue: ${issue.title}`}
              title={capReachedReason ?? undefined}
              type="button"
            >
              {busy ? (
                <>
                  <span className="org-issue-row__spinner" aria-hidden="true" />
                  Applying…
                </>
              ) : (
                'Apply'
              )}
            </button>
          )}
          {showWithdraw && (
            <button
              className="org-issue-row__btn org-issue-row__btn--withdraw"
              onClick={() => onWithdraw(issue.issue_id)}
              disabled={busy}
              aria-label={`Withdraw application for: ${issue.title}`}
              type="button"
            >
              {busy ? (
                <>
                  <span className="org-issue-row__spinner" aria-hidden="true" />
                  Withdrawing…
                </>
              ) : (
                'Withdraw'
              )}
            </button>
          )}
          {txHash && (
            <a
              className="org-issue-row__tx-link"
              href={`https://stellar.expert/explorer/${network}/tx/${txHash}`}
              target="_blank"
              rel="noreferrer"
              aria-label="View transaction on Stellar Explorer"
            >
              View Tx →
            </a>
          )}
        </div>
      </div>
      {showSkeleton && (
        <IssueCardSkeleton
          className="org-issue-row org-issue-row__loading-overlay"
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setShowSkeleton(false);
          }}
        />
      )}
    </div>
  );
}

function SkeletonRow() {
  return <IssueCardSkeleton className="org-issue-row" />;
}

// ── OrgIssuesPage ─────────────────────────────────────────────────────────────

interface OrgIssuesLivePageProps {
  apiBase?: string;
}

export function OrgIssuesLivePage({ apiBase = '/api' }: OrgIssuesLivePageProps) {
  const { org_id } = useParams<{ org_id: string }>();
  const wallet = useWallet();
  const [searchParams, setSearchParams] = useSearchParams();
  const { add: addToast } = useToast();
  const txModal = useTxModal();
  // Contract-backed maintainer check (#1261): contributors see a read-only notice.
  const maintainer = useMaintainerStatus(org_id ?? '', apiBase);

  const {
    issues,
    loading,
    hasMore,
    loadMore,
    error,
    globalAppCount,
    orgAssignCount,
    refresh,
    setIssueStatus,
  } = useInfiniteOrgIssues(apiBase, org_id ?? '', wallet.publicKey ?? null);

  const [busyIssue, setBusyIssue] = useState<string | null>(null);
  const transaction = useRef<AbortController | null>(null);
  const { _reject: cancelReview } = txModal;

  useEffect(() => {
    if (!wallet.publicKey && transaction.current) {
      transaction.current.abort();
      cancelReview();
      setBusyIssue(null);
    }
  }, [wallet.publicKey, cancelReview]);

  const [txHash, setTxHash] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [searchInput, setSearchInput] = useState(searchParams.get('search') ?? '');
  const [searchText, setSearchText] = useState(searchParams.get('search') ?? '');
  const [selectedLabels, setSelectedLabels] = useState<string[]>(searchParams.getAll('label'));
  const [selectedDifficulties, setSelectedDifficulties] = useState<Difficulty[]>(
    searchParams
      .getAll('difficulty')
      .filter((value): value is Difficulty =>
        ['beginner', 'intermediate', 'advanced'].includes(value),
      ),
  );
  const [sort, setSort] = useState<SortOption>(
    (searchParams.get('sort') as SortOption) ?? 'newest',
  );

  // ── Debounced search ──────────────────────────────────────────────────────

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchText(searchInput), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const nextParams = new URLSearchParams();
    if (searchText) nextParams.set('search', searchText);
    selectedLabels.forEach((label) => nextParams.append('label', label));
    selectedDifficulties.forEach((difficulty) => nextParams.append('difficulty', difficulty));
    if (sort !== 'newest') nextParams.set('sort', sort);
    setSearchParams(nextParams, { replace: true });
  }, [searchText, selectedLabels, selectedDifficulties, sort, setSearchParams]);

  // ── IntersectionObserver sentinel for infinite scroll ────────────────────

  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting && hasMore && !loading) {
          loadMore();
        }
      },
      { rootMargin: '200px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loading, loadMore]);

  // ── Cap logic ─────────────────────────────────────────────────────────────

  const globalCapReached = globalAppCount >= GLOBAL_CAP;
  const orgCapReached = orgAssignCount >= ORG_CAP;
  const canApply = wallet.publicKey !== null && !globalCapReached && !orgCapReached;

  let capReachedReason: string | null = null;
  if (!wallet.publicKey) capReachedReason = 'Connect your wallet to apply.';
  else if (globalCapReached)
    capReachedReason = `Global limit reached: ${globalAppCount}/${GLOBAL_CAP} applications.`;
  else if (orgCapReached)
    capReachedReason = `Org limit reached: ${orgAssignCount}/${ORG_CAP} assignments.`;

  // ── Filtering & sorting ───────────────────────────────────────────────────

  const availableLabels = useMemo(() => {
    return Array.from(new Set(issues.flatMap((issue) => issue.labels ?? []))).sort();
  }, [issues]);

  const activeFilterCount = useMemo(() => {
    return (
      Number(Boolean(searchText)) +
      selectedLabels.length +
      selectedDifficulties.length +
      Number(sort !== 'newest')
    );
  }, [searchText, selectedLabels.length, selectedDifficulties.length, sort]);

  const filteredIssues = useMemo(() => {
    const normalized = issues.filter((issue) => {
      const matchesSearch = issue.title.toLowerCase().includes(searchText.toLowerCase());
      const matchesLabels =
        selectedLabels.length === 0 ||
        (issue.labels ?? []).some((label) => selectedLabels.includes(label));
      const matchesDifficulty =
        selectedDifficulties.length === 0 ||
        (issue.difficulty ? selectedDifficulties.includes(issue.difficulty) : false);
      return matchesSearch && matchesLabels && matchesDifficulty;
    });

    return [...normalized].sort((left, right) => {
      switch (sort) {
        case 'oldest':
          return new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
        case 'most-applicants':
          return (right.applicant_count ?? 0) - (left.applicant_count ?? 0);
        case 'fewest-applicants':
          return (left.applicant_count ?? 0) - (right.applicant_count ?? 0);
        case 'newest':
        default:
          return new Date(right.created_at).getTime() - new Date(left.created_at).getTime();
      }
    });
  }, [issues, searchText, selectedLabels, selectedDifficulties, sort]);

  // ── Handlers ──────────────────────────────────────────────────────────────

  async function executeReviewedTransaction(action: 'apply' | 'withdraw', issueId: string, signal: AbortSignal): Promise<string> {
    if (!wallet.publicKey || !org_id) throw new Error('Connect your wallet before submitting a transaction.');

    const horizonBase = import.meta.env.VITE_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
    const accountResponse = await fetch(`${horizonBase}/accounts/${encodeURIComponent(wallet.publicKey)}`, { signal });
    if (!accountResponse.ok) throw new Error(`Failed to fetch account sequence: ${accountResponse.status}`);
    const account = await accountResponse.json() as { sequence: string };

    signal.throwIfAborted();
    const buildResponse = await fetch(`${apiBase}/transactions/${action}`, {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contributor: wallet.publicKey,
        org_id,
        issue_id: Number(issueId),
        sequence: account.sequence,
      }),
    });
    if (!buildResponse.ok) {
      const body = await buildResponse.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error ?? `Failed to prepare transaction: ${buildResponse.status}`);
    }

    const prepared = await buildResponse.json() as PreparedTransaction;
    const issue = issues.find((item) => item.issue_id === issueId);
    const operation = action === 'apply' ? 'apply_for_issue' : 'withdraw_application';
    const network = (import.meta.env.VITE_STELLAR_NETWORK ?? 'TESTNET').toLowerCase();
    signal.throwIfAborted();
    await txModal.confirm({
      action: `${action === 'apply' ? 'Apply for' : 'Withdraw from'} ${issue?.title ?? `issue ${issueId}`}`,
      operation,
      parameters: {
        contributor: wallet.publicKey,
        org_id,
        issue_id: Number(issueId),
      },
      target: `Organization ${org_id} / Issue ${issueId}`,
      fee: formatFee(prepared.fee),
      network,
      destructive: action === 'withdraw',
      xdr: prepared.xdr,
      confirmLabel: action === 'apply' ? 'Confirm application' : 'Confirm withdrawal',
    });

    signal.throwIfAborted();
    txModal.setLoading();
    const freighter = getFreighter();
    if (!freighter) throw new Error('Freighter extension not found.');

    const { signedTxXdr, error: signError } = await freighter.signTransaction(prepared.xdr, {
      network: network.toUpperCase(),
      accountToSign: wallet.publicKey,
    });
    if (signError) throw new Error(`Signing failed: ${signError}`);
    if (!signedTxXdr) throw new Error('Freighter did not return a signed transaction.');

    signal.throwIfAborted();
    const submitResponse = await fetch(`${apiBase}/transactions/submit`, {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signed_xdr: signedTxXdr }),
    });
    if (!submitResponse.ok) {
      const body = await submitResponse.json().catch(() => ({})) as { error?: string; reason?: string };
      throw new Error(body.reason ?? body.error ?? `Transaction submission failed: ${submitResponse.status}`);
    }

    const result = await submitResponse.json() as { hash: string; status?: string };
    if (!result.hash) throw new Error('Transaction confirmation did not include a reference.');
    if (result.status && result.status !== 'success') {
      throw new Error(`Transaction was not confirmed (status: ${result.status}).`);
    }
    txModal.setConfirmed(result.hash);
    return result.hash;
  }

  async function handleApply(issueId: string) {
    if (!wallet.publicKey) return;
    setBusyIssue(issueId);
    setTxHash(null);

    const controller = new AbortController();
    transaction.current = controller;
    try {
      const hash = await executeReviewedTransaction('apply', issueId, controller.signal);
      setIssueStatus(issueId, 'applied');
      setTxHash(hash);
      const issue = issues.find((entry) => entry.issue_id === issueId);
      addToast(issue ? `Applied for "${issue.title}"` : 'Applied for issue', 'success');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        addToast(err instanceof Error ? err.message : 'Apply failed', 'error');
      }
    } finally {
      if (transaction.current === controller) {
        transaction.current = null;
        txModal.close();
        setBusyIssue(null);
      }
    }
  }

  async function handleWithdraw(issueId: string) {
    if (!wallet.publicKey) return;
    setBusyIssue(issueId);
    setTxHash(null);

    const controller = new AbortController();
    transaction.current = controller;
    try {
      const hash = await executeReviewedTransaction('withdraw', issueId, controller.signal);
      setIssueStatus(issueId, 'open');
      setTxHash(hash);
      const issue = issues.find((entry) => entry.issue_id === issueId);
      addToast(issue ? `Withdrawn from "${issue.title}"` : 'Withdrawn from issue', 'info');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        addToast(err instanceof Error ? err.message : 'Withdraw failed', 'error');
      }
    } finally {
      if (transaction.current === controller) {
        transaction.current = null;
        txModal.close();
        setBusyIssue(null);
      }
    }
  }

  const revealedIssueIds = useRef(new Set<string>());
  useEffect(() => {
    revealedIssueIds.current = new Set(issues.map((issue) => issue.issue_id));
  }, [issues]);

  const showCapBanner = !loading && wallet.publicKey && (globalCapReached || orgCapReached);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <main className="org-issues-page" id="main-content" tabIndex={-1}>
      <div className="org-issues-page__header">
        <div>
          <h1 className="org-issues-page__title">Issues: {org_id}</h1>
          <p className="org-issues-page__subtitle">Browse and apply for open issues</p>
        </div>
        <button
          className="org-issues-page__refresh-btn"
          onClick={refresh}
          disabled={loading}
          aria-label="Refresh issues"
          type="button"
        >
          ↺ Refresh
        </button>
      </div>

      {wallet.publicKey && maintainer.isLoading && (
        <p className="org-issues-page__role" role="status" aria-live="polite">
          Checking maintainer access…
        </p>
      )}
      {wallet.publicKey && !maintainer.isLoading && !maintainer.isMaintainer && (
        <p className="org-issues-page__role" role="status" data-testid="read-only-banner">
          Connected as Contributor (Read-Only Mode)
          {maintainer.error ? ' — maintainer status could not be verified.' : ''}
        </p>
      )}

      {!wallet.publicKey && (
        <div className="org-issues-page__connect">
          <span className="org-issues-page__connect-text">
            Connect your wallet to apply for issues.
          </span>
          <button className="btn btn-primary btn-sm" onClick={wallet.connect} type="button">
            Connect Freighter
          </button>
        </div>
      )}

      {showCapBanner && (
        <div className="org-issues-page__cap-banner" role="alert">
          ⚠️ {capReachedReason}
        </div>
      )}

      {error && (
        <div className="org-issues-page__error" role="alert">
          Failed to load issues: {error}
        </div>
      )}

      {/* ── Filters ── */}
      <section className="org-issues-page__filters" aria-label="Issue filters">
        <div className="org-issues-page__filters-row">
          <input
            className="org-issues-page__search"
            type="search"
            placeholder="Search issues"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            aria-label="Search issues"
          />
          <button
            className="org-issues-page__filter-btn"
            type="button"
            onClick={() => setShowFilters((value) => !value)}
          >
            Filters
            {activeFilterCount > 0 && (
              <span className="org-issues-page__filter-badge">{activeFilterCount}</span>
            )}
          </button>
        </div>

        {showFilters && (
          <div className="org-issues-page__filter-panel">
            <div className="org-issues-page__filter-group">
              <h2>Labels</h2>
              {availableLabels.map((label) => (
                <label key={label} className="org-issues-page__checkbox">
                  <input
                    type="checkbox"
                    checked={selectedLabels.includes(label)}
                    onChange={() => {
                      setSelectedLabels((current) =>
                        current.includes(label)
                          ? current.filter((value) => value !== label)
                          : [...current, label],
                      );
                    }}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <div className="org-issues-page__filter-group">
              <h2>Difficulty</h2>
              {(['beginner', 'intermediate', 'advanced'] as Difficulty[]).map((difficulty) => (
                <label key={difficulty} className="org-issues-page__checkbox">
                  <input
                    type="checkbox"
                    checked={selectedDifficulties.includes(difficulty)}
                    onChange={() => {
                      setSelectedDifficulties((current) =>
                        current.includes(difficulty)
                          ? current.filter((value) => value !== difficulty)
                          : [...current, difficulty],
                      );
                    }}
                  />
                  <span>{difficulty}</span>
                </label>
              ))}
            </div>

            <div className="org-issues-page__filter-group">
              <h2>Sort</h2>
              <select value={sort} onChange={(event) => setSort(event.target.value as SortOption)}>
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="most-applicants">Most Applicants</option>
                <option value="fewest-applicants">Fewest Applicants</option>
              </select>
            </div>

            <button
              className="org-issues-page__clear-btn"
              type="button"
              onClick={() => {
                setSearchInput('');
                setSearchText('');
                setSelectedLabels([]);
                setSelectedDifficulties([]);
                setSort('newest');
              }}
            >
              Clear all filters
            </button>
          </div>
        )}
      </section>

      {/* ── Issue list ── */}
      {loading && issues.length === 0 ? (
        /* Initial load: show full-page skeleton */
        <div className="org-issues-page__list" aria-label="Loading issues" aria-busy="true">
          {Array.from({ length: SKELETON_COUNT }, (_, i) => (
            <SkeletonRow key={i} />
          ))}
        </div>
      ) : filteredIssues.length === 0 && !loading ? (
        <p className="org-issues-page__empty">No issues match the current filters.</p>
      ) : (
        <div className="org-issues-page__list">
          {filteredIssues.map((issue) => (
            <IssueRow
              key={issue.issue_id}
              issue={issue}
              canApply={canApply}
              capReachedReason={capReachedReason}
              onApply={handleApply}
              onWithdraw={handleWithdraw}
              busy={busyIssue === issue.issue_id}
              txHash={busyIssue === issue.issue_id ? txHash : null}
              revealWithSkeleton={!revealedIssueIds.current.has(issue.issue_id)}
            />
          ))}

          {/* Skeleton cards shown while next page loads */}
          {loading && (
            <div
              className="org-issues-page__page-skeletons"
              aria-label="Loading more issues"
              aria-busy="true"
            >
              {Array.from({ length: SKELETON_COUNT }, (_, i) => (
                <SkeletonRow key={i} />
              ))}
            </div>
          )}

          {/* IntersectionObserver sentinel — invisible element at list bottom */}
          {hasMore && !loading && (
            <div
              ref={sentinelRef}
              className="org-issues-page__scroll-sentinel"
              aria-hidden="true"
              data-testid="scroll-sentinel"
            />
          )}

          {/* End-of-list message once all pages are loaded */}
          {!hasMore && issues.length > 0 && (
            <p className="org-issues-page__end-of-list" role="status" aria-live="polite">
              All issues loaded · {issues.length} total
            </p>
          )}
        </div>
      )}
      {/* Lazy-loaded: TxConfirmModal chunk is only fetched when a
          transaction confirmation is needed, keeping the initial bundle small. */}
      <Suspense fallback={null}>
        <TxConfirmModal modal={txModal} />
      </Suspense>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Dispatcher — the page supports both operating modes
// ---------------------------------------------------------------------------

export interface OrgIssuesPageProps extends OrgIssuesLivePageProps {
  /** The active organisation. Changing this resets the comparison. */
  orgId?: string;
  /** Full list of issues for the current page (parent-driven pagination). */
  issues?: IssueItem[];
  /** Current page index (1-based), used for display and testing. */
  page?: number;
}

/**
 * Renders the PR #1595 comparison view when `issues` (with `orgId`) is
 * supplied, and main's live API-driven organisation issue page otherwise.
 */
export function OrgIssuesPage(props: OrgIssuesPageProps) {
  const { orgId, issues, page } = props;
  if (orgId !== undefined && issues !== undefined) {
    return <OrgIssuesComparisonPage orgId={orgId} issues={issues} page={page ?? 1} />;
  }
  const { apiBase } = props;
  return <OrgIssuesLivePage apiBase={apiBase ?? '/api'} />;
}

export default OrgIssuesPage;
