/**
 * useInfiniteOrgIssues — unit tests
 *
 * Covers the three acceptance criteria for issue #532:
 *
 * AC-1  An overlapping issue (same org_id + issue_id) that appears in two
 *       consecutive pages is present exactly once in the accumulated list.
 *
 * AC-2  A page whose every issue is a duplicate (no new items) but whose
 *       next_cursor is new still advances pagination so the subsequent page
 *       can be fetched.
 *
 * AC-3  When the server returns a next_cursor that was already fetched,
 *       hasMore is set to false and no further fetch is made.
 *
 * Reproduction steps (manual)
 * ----------------------------
 * 1. Open the OrgIssuesPage and scroll to the bottom while the backend is
 *    under load.  Observe that issues appear once even when the server shifts
 *    the page boundary between requests.
 * 2. To reproduce AC-3: mock the backend to return the same cursor on every
 *    response and confirm the UI stops requesting more data.
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useInfiniteOrgIssues, PAGE_SIZE } from './useInfiniteOrgIssues';
import type { OrgIssue } from './useInfiniteOrgIssues';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const API = '/api';
const ORG = 'stellar-org';

/** Build a minimal OrgIssue fixture */
function makeIssue(id: string, overrides: Partial<OrgIssue> = {}): OrgIssue {
  return {
    issue_id:    id,
    org_id:      ORG,
    title:       `Issue ${id}`,
    status:      'open',
    created_at:  '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/** Build the PageResponse shape returned by the API */
function pageResponse(issues: OrgIssue[], next_cursor: string | null) {
  return {
    issues: issues.map(({ issue_id, org_id, title, reward_xlm, created_at, labels, difficulty, applicant_count }) => ({
      issue_id, org_id, title, status: 'open', reward_xlm, created_at, labels, difficulty, applicant_count,
    })),
    next_cursor,
  };
}

/** Stub global.fetch to serve successive responses in order */
function stubFetch(...responses: ReturnType<typeof pageResponse>[]) {
  const queue = [...responses];
  global.fetch = vi.fn().mockImplementation((url: string) => {
    // Contributor-state endpoints return empty data
    if (
      url.includes('/applications') ||
      url.includes('/assignments') ||
      url.includes('/counts')
    ) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
    }
    const next = queue.shift();
    if (!next) {
      return Promise.resolve({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: 'no more mocked responses' }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(next) });
  });
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// AC-1: Overlapping issue appears exactly once
// ---------------------------------------------------------------------------

describe('AC-1: overlapping issue deduplication', () => {
  it('shows the overlapping issue exactly once after two pages', async () => {
    const sharedIssue = makeIssue('overlap-1');
    const page1Issues = [makeIssue('a'), makeIssue('b'), sharedIssue];
    const page2Issues = [sharedIssue, makeIssue('c')];

    stubFetch(
      pageResponse(page1Issues, 'cursor-page-2'),
      pageResponse(page2Issues, null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    // Wait for the first page to load
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.issues).toHaveLength(3);

    // Load the second page
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    const ids = result.current.issues.map((i) => i.issue_id);
    // overlap-1 must appear exactly once
    expect(ids.filter((id) => id === 'overlap-1')).toHaveLength(1);
    // All distinct issues must be present
    expect(ids).toContain('a');
    expect(ids).toContain('b');
    expect(ids).toContain('c');
    expect(ids).toHaveLength(4);
  });

  it('preserves the original list position of an overlapping issue', async () => {
    const sharedIssue = makeIssue('overlap-2');
    const page1Issues = [makeIssue('first'), sharedIssue, makeIssue('third')];
    const page2Issues = [sharedIssue, makeIssue('fourth')];

    stubFetch(
      pageResponse(page1Issues, 'cursor-p2'),
      pageResponse(page2Issues, null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    const ids = result.current.issues.map((i) => i.issue_id);
    // overlap-2 was at index 1 in page 1; it must remain before 'third'
    expect(ids.indexOf('overlap-2')).toBeLessThan(ids.indexOf('third'));
    // The new issue from page 2 is appended at the end
    expect(ids[ids.length - 1]).toBe('fourth');
  });

  it('updates changed fields on a duplicate without changing its position', async () => {
    const original = makeIssue('x', { title: 'Old title', applicant_count: 1 });
    const updated  = makeIssue('x', { title: 'New title', applicant_count: 5 });

    stubFetch(
      pageResponse([original, makeIssue('y')], 'cursor-2'),
      pageResponse([updated, makeIssue('z')], null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    const issueX = result.current.issues.find((i) => i.issue_id === 'x');
    expect(issueX?.title).toBe('New title');
    expect(issueX?.applicant_count).toBe(5);
    // Position is still first
    expect(result.current.issues[0].issue_id).toBe('x');
  });
});

// ---------------------------------------------------------------------------
// AC-2: Duplicate-only page with a new cursor still advances pagination
// ---------------------------------------------------------------------------

describe('AC-2: all-duplicate page with new cursor advances pagination', () => {
  it('leaves hasMore=true after a page of only duplicates when cursor is new', async () => {
    const existing = [makeIssue('dup-1'), makeIssue('dup-2')];

    // Page 1: two fresh issues, cursor to page 2
    // Page 2: same two issues again, but a NEW cursor pointing to page 3
    // Page 3: one new issue, no further cursor
    stubFetch(
      pageResponse(existing, 'cursor-p2'),
      pageResponse(existing, 'cursor-p3'),
      pageResponse([makeIssue('new-1')], null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    // After page 1, pagination should still be open
    expect(result.current.hasMore).toBe(true);

    // Load page 2 (all duplicates, but new cursor)
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    // The hook must still think there is more to load
    expect(result.current.hasMore).toBe(true);

    // Load page 3 — new content arrives
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.issues.map((i) => i.issue_id)).toContain('new-1');
    // Duplicates still appear only once
    expect(result.current.issues.filter((i) => i.issue_id === 'dup-1')).toHaveLength(1);
  });

  it('makes exactly 3 fetch calls for the 3-page sequence above', async () => {
    const existing = [makeIssue('d1'), makeIssue('d2')];

    stubFetch(
      pageResponse(existing, 'cursor-p2'),
      pageResponse(existing, 'cursor-p3'),
      pageResponse([makeIssue('n1')], null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    // 3 issues-endpoint calls (contributor state endpoints are filtered separately)
    const issueCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([url]: [string]) => url.includes('/issues'),
    );
    expect(issueCalls).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// AC-3: Repeated cursor stops fetching
// ---------------------------------------------------------------------------

describe('AC-3: repeated next_cursor stops pagination', () => {
  it('sets hasMore=false when the server returns a cursor already seen', async () => {
    const issues = [makeIssue('r1'), makeIssue('r2')];

    // Both pages return the same next_cursor — the second time is a repeat
    stubFetch(
      pageResponse(issues, 'repeat-cursor'),
      pageResponse(issues, 'repeat-cursor'),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    // After page 1, hasMore is true (cursor is new)
    expect(result.current.hasMore).toBe(true);

    // Load page 2 — server echoes back the same cursor
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Hook must have detected the loop and stopped
    expect(result.current.hasMore).toBe(false);
  });

  it('does not call fetch again after a repeated cursor is detected', async () => {
    const issues = [makeIssue('s1')];

    stubFetch(
      pageResponse(issues, 'loop-cursor'),
      pageResponse(issues, 'loop-cursor'),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    // hasMore is false — a loadMore() call here must be a no-op
    const callCountBefore = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([url]: [string]) => url.includes('/issues'),
    ).length;

    act(() => { result.current.loadMore(); });
    // No new fetch should happen
    await new Promise((r) => setTimeout(r, 50));

    const callCountAfter = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([url]: [string]) => url.includes('/issues'),
    ).length;

    expect(callCountAfter).toBe(callCountBefore);
  });

  it('sets hasMore=false when next_cursor is null', async () => {
    stubFetch(pageResponse([makeIssue('e1')], null));

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMore).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// General behaviour
// ---------------------------------------------------------------------------

describe('general behaviour', () => {
  it('starts with loading=true and no issues', () => {
    // Fetch never resolves during this check
    global.fetch = vi.fn().mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );
    expect(result.current.loading).toBe(true);
    expect(result.current.issues).toHaveLength(0);
  });

  it('sets error on non-ok response', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503, json: () => Promise.resolve({}) });
    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toMatch(/503/);
  });

  it('refresh() resets accumulated issues and re-fetches from the start', async () => {
    const page1 = [makeIssue('rf-1'), makeIssue('rf-2')];
    const refreshed = [makeIssue('rf-new')];

    stubFetch(
      pageResponse(page1, null),
      pageResponse(refreshed, null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.issues).toHaveLength(2);

    act(() => { result.current.refresh(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.issues).toHaveLength(1);
    expect(result.current.issues[0].issue_id).toBe('rf-new');
  });

  it('uses the cursor parameter in the URL for page 2', async () => {
    stubFetch(
      pageResponse([makeIssue('u1')], 'my-cursor-token'),
      pageResponse([makeIssue('u2')], null),
    );

    const { result } = renderHook(() =>
      useInfiniteOrgIssues(API, ORG, null),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loading).toBe(false));

    const urls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map(([url]: [string]) => url)
      .filter((url: string) => url.includes('/issues'));

    expect(urls[0]).not.toContain('cursor=');
    expect(urls[1]).toContain('cursor=my-cursor-token');
  });

  it('does not accumulate issues when PAGE_SIZE constant is reachable', () => {
    // Just a sanity-check on the exported constant
    expect(PAGE_SIZE).toBeGreaterThan(0);
  });
});
