/**
 * useInfiniteOrgIssues — issue #532
 *
 * Paginated variant of useOrgIssues. Fetches issues in pages of PAGE_SIZE
 * from GET /api/orgs/:orgId/issues?limit=&cursor= and accumulates them so
 * the caller can implement infinite scroll without re-fetching previous pages.
 *
 * Deduplication: issues are merged by their scoped identity key
 * `${org_id}:${issue_id}`. When the same issue appears in a later page (e.g.
 * because new issues shifted pagination boundaries), its position in the
 * accumulated list is preserved and any changed fields are updated in-place.
 *
 * Cursor loop detection: if the server returns a `next_cursor` that has already
 * been fetched, loading stops to prevent an infinite loop.
 *
 * Usage:
 *   const { issues, loading, hasMore, loadMore, error, globalAppCount,
 *           orgAssignCount, setIssueStatus } = useInfiniteOrgIssues(apiBase, orgId, pubKey);
 *
 *   // Trigger the next page (e.g. from an IntersectionObserver callback):
 *   if (hasMore && !loading) loadMore();
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import type { IssueStatus, OrgIssue, Difficulty } from './useOrgIssues';
export type { IssueStatus, OrgIssue, Difficulty } from './useOrgIssues';

export const PAGE_SIZE = 20;

export interface UseInfiniteOrgIssuesResult {
  /** Accumulated issues across all loaded pages, deduplicated by org_id+issue_id */
  issues: OrgIssue[];
  /** True while any page is being fetched */
  loading: boolean;
  /** True when there are more pages to load */
  hasMore: boolean;
  /** Fetch the next page. No-op when loading or !hasMore. */
  loadMore: () => void;
  /** Re-fetch from the first page, discarding accumulated state */
  refresh: () => void;
  error: string | null;
  globalAppCount: number;
  orgAssignCount: number;
  /** Optimistically update a single issue's status */
  setIssueStatus: (issueId: string, status: IssueStatus) => void;
}

interface RawIssue {
  issue_id: string;
  org_id: string;
  title: string;
  status: string;
  reward_xlm?: number;
  created_at: string;
  labels?: string[];
  difficulty?: Difficulty;
  applicant_count?: number;
}

/** Shape returned by the paginated issues endpoint */
interface PageResponse {
  issues: RawIssue[];
  /** Opaque token for the next page, or null/absent when there are no more pages */
  next_cursor: string | null;
}

interface RawApplication {
  issue_id: string;
}

interface RawAssignment {
  issue_id: string;
}

/** Composite identity key for an issue scoped to its org */
function issueKey(orgId: string, issueId: string): string {
  return `${orgId}:${issueId}`;
}

/**
 * Merge incoming issues into an existing ordered list.
 *
 * Rules:
 * - Issues already in `prev` retain their position; changed fields are updated.
 * - Issues not yet seen are appended in arrival order.
 */
function mergeIssues(prev: OrgIssue[], incoming: OrgIssue[]): OrgIssue[] {
  // Build a mutable copy and an index of positions
  const result = [...prev];
  const positionMap = new Map<string, number>();
  for (let i = 0; i < result.length; i++) {
    positionMap.set(issueKey(result[i].org_id, result[i].issue_id), i);
  }

  for (const issue of incoming) {
    const key = issueKey(issue.org_id, issue.issue_id);
    const existing = positionMap.get(key);
    if (existing !== undefined) {
      // Update changed fields in-place, preserving position
      result[existing] = { ...result[existing], ...issue };
    } else {
      positionMap.set(key, result.length);
      result.push(issue);
    }
  }

  return result;
}

export function useInfiniteOrgIssues(
  apiBase: string,
  orgId: string,
  contributorAddress: string | null,
): UseInfiniteOrgIssuesResult {
  const [issues, setIssues]            = useState<OrgIssue[]>([]);
  const [loading, setLoading]          = useState(false);
  const [hasMore, setHasMore]          = useState(true);
  const [error, setError]              = useState<string | null>(null);
  const [globalAppCount, setGlobalApp] = useState(0);
  const [orgAssignCount, setOrgAssign] = useState(0);

  // Cursor for the next page; null means start from the beginning
  const nextCursorRef = useRef<string | null>(null);
  // Cursors already fetched — used to detect server-side loops
  const seenCursorsRef = useRef(new Set<string>());
  // Guard against multiple simultaneous fetches
  const fetchingRef = useRef(false);

  // Pre-fetched contributor state so we don't re-fetch on every page turn
  const appliedRef      = useRef(new Set<string>());
  const assignedRef     = useRef(new Set<string>());
  const statsLoadedRef  = useRef(false);

  // ── Fetch contributor status once (first page load) ───────────────────────

  const fetchContributorState = useCallback(async () => {
    if (!contributorAddress || statsLoadedRef.current) return;

    const [appsRes, asgnRes, statsRes] = await Promise.allSettled([
      fetch(`${apiBase}/contributors/${encodeURIComponent(contributorAddress)}/applications`),
      fetch(`${apiBase}/contributors/${encodeURIComponent(contributorAddress)}/assignments`),
      fetch(`${apiBase}/contributors/${encodeURIComponent(contributorAddress)}/counts`),
    ]);

    if (appsRes.status === 'fulfilled' && appsRes.value.ok) {
      const apps: RawApplication[] = await appsRes.value.json();
      appliedRef.current = new Set(apps.map((a) => a.issue_id));
    }
    if (asgnRes.status === 'fulfilled' && asgnRes.value.ok) {
      const asgns: RawAssignment[] = await asgnRes.value.json();
      assignedRef.current = new Set(asgns.map((a) => a.issue_id));
    }
    if (statsRes.status === 'fulfilled' && statsRes.value.ok) {
      const stats = (await statsRes.value.json()) as {
        totalApplications: number;
        byOrganization: { org_id: string; assignments: number }[];
      };
      setGlobalApp(stats.totalApplications ?? 0);
      const orgRow = stats.byOrganization?.find((r) => r.org_id === orgId);
      setOrgAssign(orgRow?.assignments ?? 0);
    }

    statsLoadedRef.current = true;
  }, [apiBase, contributorAddress, orgId]);

  // ── Core page fetcher ─────────────────────────────────────────────────────

  const fetchPage = useCallback(async (cursor: string | null, isFirstPage: boolean) => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      // Fetch contributor state on the first page of each session
      if (isFirstPage) {
        statsLoadedRef.current = false;
        await fetchContributorState();
      }

      // Record this cursor as seen before fetching so a repeated cursor is
      // caught even if the server echoes back the same cursor with new content
      const cursorKey = cursor ?? '';
      seenCursorsRef.current.add(cursorKey);

      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) params.set('cursor', cursor);
      const url = `${apiBase}/orgs/${encodeURIComponent(orgId)}/issues?${params.toString()}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Issues fetch failed: ${res.status}`);

      const page: PageResponse = await res.json();
      const rawIssues = page.issues ?? [];
      const nextCursor = page.next_cursor ?? null;

      // Merge status from contributor state
      const incoming: OrgIssue[] = rawIssues.map((raw) => {
        let status: IssueStatus = 'open';
        if (assignedRef.current.has(raw.issue_id))     status = 'assigned';
        else if (appliedRef.current.has(raw.issue_id)) status = 'applied';
        return {
          issue_id:        raw.issue_id,
          org_id:          raw.org_id,
          title:           raw.title,
          status,
          reward_xlm:      raw.reward_xlm,
          created_at:      raw.created_at,
          labels:          raw.labels,
          difficulty:      raw.difficulty,
          applicant_count: raw.applicant_count,
        };
      });

      setIssues((prev) => (isFirstPage ? incoming : mergeIssues(prev, incoming)));

      // Determine whether more pages exist
      if (!nextCursor) {
        // Server signalled end of results
        setHasMore(false);
        nextCursorRef.current = null;
      } else if (seenCursorsRef.current.has(nextCursor)) {
        // We've fetched with this cursor before — stop to prevent a loop
        setHasMore(false);
        nextCursorRef.current = null;
      } else {
        setHasMore(true);
        nextCursorRef.current = nextCursor;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
      fetchingRef.current = false;
    }
  }, [apiBase, orgId, fetchContributorState]);

  // ── Initial load + reset when orgId / contributor changes ─────────────────

  useEffect(() => {
    nextCursorRef.current = null;
    seenCursorsRef.current = new Set();
    appliedRef.current = new Set();
    assignedRef.current = new Set();
    statsLoadedRef.current = false;
    setIssues([]);
    setHasMore(true);
    void fetchPage(null, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, orgId, contributorAddress]);

  // ── Public API ────────────────────────────────────────────────────────────

  const loadMore = useCallback(() => {
    if (loading || !hasMore || fetchingRef.current) return;
    void fetchPage(nextCursorRef.current, false);
  }, [loading, hasMore, fetchPage]);

  const refresh = useCallback(() => {
    nextCursorRef.current = null;
    seenCursorsRef.current = new Set();
    appliedRef.current = new Set();
    assignedRef.current = new Set();
    statsLoadedRef.current = false;
    setIssues([]);
    setHasMore(true);
    void fetchPage(null, true);
  }, [fetchPage]);

  function setIssueStatus(issueId: string, status: IssueStatus) {
    setIssues((prev) =>
      prev.map((i) => (i.issue_id === issueId ? { ...i, status } : i)),
    );
  }

  return {
    issues,
    loading,
    hasMore,
    loadMore,
    refresh,
    error,
    globalAppCount,
    orgAssignCount,
    setIssueStatus,
  };
}
