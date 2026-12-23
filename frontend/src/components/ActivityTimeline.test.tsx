import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActivityTimeline, type TimelineEvent } from "./ActivityTimeline";

describe("ActivityTimeline date group disclosures", () => {
  it("toggles groups independently, hides collapsed links, and keeps focus on the heading", async () => {
    const events: TimelineEvent[] = [
      {
        id: "today-event",
        event_type: "applied",
        issue_title: "Recent activity",
        issue_id: 11,
        org_id: "org-a",
        timestamp: new Date().toISOString(),
      },
      {
        id: "older-event",
        event_type: "assigned",
        issue_title: "Earlier activity",
        issue_id: 12,
        org_id: "org-a",
        timestamp: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(),
      },
    ];
    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({ events, pagination: { hasMore: false } }),
    }) as Response);

    render(<ActivityTimeline address="GTEST" fetchFn={fetchFn} />);

    const todayToggle = await screen.findByRole("button", { name: /Today 1 event/ });
    const olderToggle = screen.getByRole("button", { name: /Older 1 event/ });
    await waitFor(() => expect(todayToggle).toHaveAttribute("aria-expanded", "true"));
    expect(olderToggle).toHaveAttribute("aria-expanded", "true");

    todayToggle.focus();
    fireEvent.click(todayToggle);

    expect(todayToggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(todayToggle);
    expect(screen.queryByRole("link", { name: "Recent activity" })).not.toBeInTheDocument();
    expect(olderToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Earlier activity" })).toBeInTheDocument();
  });
});
