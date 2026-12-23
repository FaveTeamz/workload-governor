import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { EventHistoryTable, type ContractEvent } from "./EventHistoryTable";

const events: ContractEvent[] = [
  {
    id: "earlier",
    event_type: "application",
    org_id: "earlier-org",
    issue_id: "1",
    timestamp: "2024-01-01T23:30:00Z",
    tx_hash: "hash-1",
  },
  {
    id: "later",
    event_type: "assignment",
    org_id: "later-org",
    issue_id: "2",
    timestamp: "2024-01-02T00:30:00Z",
    tx_hash: "hash-2",
  },
  {
    id: "invalid",
    event_type: "completion",
    org_id: "invalid-org",
    issue_id: "3",
    timestamp: "not-a-date",
    tx_hash: "hash-3",
  },
];

describe("EventHistoryTable timestamp zone preference", () => {
  it("switches between local and UTC display without changing row order", () => {
    render(<EventHistoryTable events={events} />);
    const rowsBefore = screen.getAllByRole("row").slice(1).map((row) => row.textContent);

    fireEvent.change(screen.getByRole("combobox", { name: "Timestamp display zone" }), {
      target: { value: "utc" },
    });

    expect(screen.getByRole("status")).toHaveTextContent("Times shown in UTC");
    const rowsAfter = screen.getAllByRole("row").slice(1).map((row) => row.textContent);
    expect(rowsAfter).toEqual(rowsBefore);
    expect(within(screen.getAllByRole("row")[1]).getByText(/Jan 2, 2024/)).toBeInTheDocument();
    expect(within(screen.getAllByRole("row")[2]).getByText(/Jan 1, 2024/)).toBeInTheDocument();
  });

  it("shows a fallback for invalid timestamps", () => {
    render(<EventHistoryTable events={events} />);
    expect(screen.getByText("Invalid timestamp")).toBeInTheDocument();
  });
});
