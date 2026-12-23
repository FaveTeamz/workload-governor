/**
 * useContributorProfile — fetches GET /api/contributors/:address
 *
 * Returns the full contributor profile:
 *   - address
 *   - global_application_count  (pending applications, max 15)
 *   - global_assignment_count   (total assignments)
 *   - orgs                      (per-org breakdown)
 *   - recent_events             (last 50, newest first)
 *
 * State machine:
 *   idle → loading → ready | not-found | error
 */
import { useState, useEffect, useCallback, useRef } from 'react';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OrgBreakdown {
  org_id: string;
  applications: number;
  assignments: number;
}

export interface ContributorEvent {
  id: number;
  event_type: string;
  org_id: string | null;
  issue_id: number | null;
  tx_hash: string;
  ledger: number;
  timestamp: string;
}

export interface ContributorProfile {
  address: string;
  global_application_count: number;
  global_assignment_count: number;
  orgs: OrgBreakdown[];
  recent_events: ContributorEvent[];
}

export type ProfileState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error';

export interface UseContributorProfileResult {
  profile: ContributorProfile | null;
  state: ProfileState;
  error: string | null;
  refresh: () => void;
  lastSuccessfulFetch: number | null;
  isRefreshing: boolean;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useContributorProfile(
  apiBase: string,
  address: string | undefined,
): UseContributorProfileResult {
  const [profile, setProfile] = useState<ContributorProfile | null>(null);
  const [state, setState]     = useState<ProfileState>('idle');
  const [error, setError]     = useState<string | null>(null);
  const [lastSuccessfulFetch, setLastSuccessfulFetch] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // In-flight request promise, shared across repeated refresh clicks.
  const inFlightRef = useRef<Promise<void> | null>(null);

  const load = useCallback(async () => {
    if (!address) return;

    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    setState('loading');
    setIsRefreshing(true);
    setError(null);

    const request = (async () => {
      try {
        const res = await fetch(`${apiBase}/contributors/${encodeURIComponent(address)}`);

        if (res.status === 404) {
          setState('not-found');
          setProfile(null);
          return;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const data = await res.json() as ContributorProfile;
        setProfile(data);
        setState('ready');
        setLastSuccessfulFetch(Date.now());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        setState('error');
      } finally {
        inFlightRef.current = null;
        setIsRefreshing(false);
      }
    })();

    inFlightRef.current = request;
    return request;
  }, [apiBase, address]);

  useEffect(() => {
    // Changing contributors resets the timestamp and drops any in-flight request.
    inFlightRef.current = null;
    setLastSuccessfulFetch(null);
    setIsRefreshing(false);
    if (address) void load();
  }, [address, load]);

  return { profile, state, error, refresh: load, lastSuccessfulFetch, isRefreshing };
}
