import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDashboard } from "./useDashboard";

function response(totalApplications: number) {
  return {
    ok: true,
    json: async () => ({ totalApplications, byOrganization: [] }),
  } as Response;
}

afterEach(() => vi.restoreAllMocks());

describe("useDashboard request retries", () => {
  it("retries only counts and keeps the last successful counts after a failed retry", async () => {
    const fetchMock = vi.spyOn(global, "fetch")
      .mockResolvedValueOnce(response(4))
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce(response(6));
    const { result } = renderHook(() => useDashboard("/api", "wallet-a"));

    await waitFor(() => expect(result.current.data?.globalApplicationCount).toBe(4));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toMatch(/503/);
    expect(result.current.data?.globalApplicationCount).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => { await result.current.refresh(); });
    expect(result.current.data?.globalApplicationCount).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith("/counts"))).toBe(true);
  });

  it("ignores a response from a previous wallet", async () => {
    let finishOldRequest!: (value: Response) => void;
    const fetchMock = vi.spyOn(global, "fetch")
      .mockImplementationOnce(() => new Promise((resolve) => { finishOldRequest = resolve; }))
      .mockResolvedValueOnce(response(9));
    const { result, rerender } = renderHook(({ address }) => useDashboard("/api", address), {
      initialProps: { address: "wallet-old" as string | null },
    });

    rerender({ address: "wallet-new" });
    await waitFor(() => expect(result.current.data?.globalApplicationCount).toBe(9));
    await act(async () => { finishOldRequest(response(2)); });

    expect(result.current.data?.globalApplicationCount).toBe(9);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
