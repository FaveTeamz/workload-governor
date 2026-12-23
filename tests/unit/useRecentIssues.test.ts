import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useRecentIssues, RECENT_ISSUES_KEY } from '../../frontend/src/hooks/useRecentIssues';

beforeEach(() => sessionStorage.clear());

describe('useRecentIssues', () => {
  it('adding an issue prepends to the front', () => {
    const { result } = renderHook(() => useRecentIssues());

    act(() => {
      result.current.addRecentIssue('org1', '1', 'Issue One');
    });
    act(() => {
      result.current.addRecentIssue('org1', '2', 'Issue Two');
    });

    expect(result.current.recentIssues[0]).toMatchObject({ orgId: 'org1', issueId: '2' });
    expect(result.current.recentIssues[1]).toMatchObject({ orgId: 'org1', issueId: '1' });
  });

  it('revisiting an existing entry moves it to the front', () => {
    const { result } = renderHook(() => useRecentIssues());

    act(() => { result.current.addRecentIssue('org1', 'A', 'Issue A'); });
    act(() => { result.current.addRecentIssue('org1', 'B', 'Issue B'); });
    act(() => { result.current.addRecentIssue('org1', 'C', 'Issue C'); });
    // State after 3 adds: [C, B, A]
    act(() => { result.current.addRecentIssue('org1', 'A', 'Issue A'); });
    // Expected: [A, C, B]

    const ids = result.current.recentIssues.map((i) => i.issueId);
    expect(ids).toEqual(['A', 'C', 'B']);
  });

  it('same issueId in different orgs are distinct entries', () => {
    const { result } = renderHook(() => useRecentIssues());

    act(() => { result.current.addRecentIssue('alpha', '1', 'Alpha Issue'); });
    act(() => { result.current.addRecentIssue('beta', '1', 'Beta Issue'); });

    expect(result.current.recentIssues).toHaveLength(2);
    expect(result.current.recentIssues.some((i) => i.orgId === 'alpha')).toBe(true);
    expect(result.current.recentIssues.some((i) => i.orgId === 'beta')).toBe(true);
  });

  it('eleventh entry evicts the oldest', () => {
    const { result } = renderHook(() => useRecentIssues());

    for (let n = 1; n <= 11; n++) {
      act(() => {
        result.current.addRecentIssue('org1', String(n), `Issue ${n}`);
      });
    }

    expect(result.current.recentIssues).toHaveLength(10);
    // issueId '1' was added first and should have been evicted
    expect(result.current.recentIssues.some((i) => i.issueId === '1')).toBe(false);
    // issueId '11' was added last and should be at the front
    expect(result.current.recentIssues[0]).toMatchObject({ issueId: '11' });
  });

  it('clear removes all entries and clears sessionStorage', () => {
    const { result } = renderHook(() => useRecentIssues());

    act(() => { result.current.addRecentIssue('org1', '1', 'Issue One'); });
    act(() => { result.current.addRecentIssue('org1', '2', 'Issue Two'); });

    act(() => { result.current.clearRecentIssues(); });

    expect(result.current.recentIssues).toHaveLength(0);
    expect(sessionStorage.getItem(RECENT_ISSUES_KEY)).toBeNull();
  });
});
