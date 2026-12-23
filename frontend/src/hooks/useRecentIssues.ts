import { useState, useCallback } from 'react';

export interface RecentIssue {
  orgId: string;
  issueId: string;
  title: string;
}

export const RECENT_ISSUES_KEY = 'wg_recent_issues';
const MAX_RECENT = 10;

function loadFromStorage(): RecentIssue[] {
  try {
    const raw = sessionStorage.getItem(RECENT_ISSUES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Validate each entry has the required shape
    return parsed.filter(
      (item): item is RecentIssue =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.orgId === 'string' &&
        typeof item.issueId === 'string' &&
        typeof item.title === 'string',
    );
  } catch {
    return [];
  }
}

function saveToStorage(issues: RecentIssue[]): void {
  try {
    sessionStorage.setItem(RECENT_ISSUES_KEY, JSON.stringify(issues));
  } catch {
    // sessionStorage unavailable (e.g. private-browsing quota); silently ignore
  }
}

export function useRecentIssues() {
  const [recentIssues, setRecentIssues] = useState<RecentIssue[]>(() =>
    loadFromStorage(),
  );

  const addRecentIssue = useCallback(
    (orgId: string, issueId: string, title: string) => {
      setRecentIssues((prev) => {
        // Remove any existing entry with the same orgId+issueId combo
        const filtered = prev.filter(
          (item) => !(item.orgId === orgId && item.issueId === issueId),
        );
        // Prepend to front and cap at MAX_RECENT
        const updated = [{ orgId, issueId, title }, ...filtered].slice(
          0,
          MAX_RECENT,
        );
        saveToStorage(updated);
        return updated;
      });
    },
    [],
  );

  const clearRecentIssues = useCallback(() => {
    sessionStorage.removeItem(RECENT_ISSUES_KEY);
    setRecentIssues([]);
  }, []);

  return { recentIssues, addRecentIssue, clearRecentIssues };
}
