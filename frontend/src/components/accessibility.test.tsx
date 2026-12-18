/**
 * Accessibility tests — closes #648
 *
 * Uses axe-core to verify no accessibility violations in the
 * status-bearing components after the color-blind-friendly update.
 */
import { render } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import axe from "axe-core";
import { MemoryRouter } from "react-router-dom";
import { IssueCard } from "./IssueCard";
import { AssignmentCard } from "./AssignmentCard";
import { Gauge } from "./Gauge";
import { WorkloadGauge } from "./WorkloadGauge";
import { EventHistoryTable, type ContractEvent } from "./EventHistoryTable";

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function noViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    // Suppress color-contrast checks since we don't have CSS in jsdom
    rules: { "color-contrast": { enabled: false } },
  });
  if (results.violations.length > 0) {
    const msgs = results.violations.map(
      (v) =>
        `[${v.id}] ${v.description}\n  ${v.nodes.map((n) => n.html).join("\n  ")}`
    );
    throw new Error(`Accessibility violations:\n${msgs.join("\n\n")}`);
  }
  expect(results.violations).toHaveLength(0);
}

// ─── IssueCard ────────────────────────────────────────────────────────────────

describe("IssueCard accessibility", () => {
  const BASE = { id: "42", org: "stellar-org", title: "Fix TTL bug" } as const;

  it("open status has no a11y violations", async () => {
    const { container } = render(<IssueCard {...BASE} status="open" />);
    await noViolations(container);
  });

  it("applied (pending) status has no a11y violations", async () => {
    const { container } = render(<IssueCard {...BASE} status="applied" />);
    await noViolations(container);
  });

  it("assigned status has no a11y violations", async () => {
    const { container } = render(<IssueCard {...BASE} status="assigned" />);
    await noViolations(container);
  });

  it("completed status has no a11y violations", async () => {
    const { container } = render(<IssueCard {...BASE} status="completed" />);
    await noViolations(container);
  });

  it("disabled apply button with reason has no a11y violations", async () => {
    const { container } = render(
      <IssueCard
        {...BASE}
        status="open"
        applyDisabledReason="Global limit of 15 reached"
      />
    );
    await noViolations(container);
  });
});

// ─── AssignmentCard ───────────────────────────────────────────────────────────

describe("AssignmentCard accessibility", () => {
  const BASE = {
    issueId: "a1",
    org: "stellar-org",
    title: "Optimize WASM binary size",
    contributor: "GBXXX1ABCDEFGHIJKLMNO12345",
  } as const;

  it("assigned status has no a11y violations", async () => {
    const { container } = render(
      <AssignmentCard {...BASE} status="assigned" />
    );
    await noViolations(container);
  });

  it("completed status has no a11y violations", async () => {
    const { container } = render(
      <AssignmentCard {...BASE} status="completed" />
    );
    await noViolations(container);
  });

  it("revoked status has no a11y violations", async () => {
    const { container } = render(
      <AssignmentCard {...BASE} status="revoked" />
    );
    await noViolations(container);
  });

  it("with action buttons has no a11y violations", async () => {
    const { container } = render(
      <AssignmentCard
        {...BASE}
        status="assigned"
        onComplete={() => {}}
        onRevoke={() => {}}
      />
    );
    await noViolations(container);
  });
});

// ─── Gauge ────────────────────────────────────────────────────────────────────

describe("Gauge accessibility", () => {
  it("low workload (value=3) has no a11y violations", async () => {
    const { container } = render(
      <Gauge value={3} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("medium workload (value=10) has no a11y violations", async () => {
    const { container } = render(
      <Gauge value={10} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("high workload (value=14) has no a11y violations", async () => {
    const { container } = render(
      <Gauge value={14} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("with tooltip has no a11y violations", async () => {
    const { container } = render(
      <Gauge value={7} max={15} label="Global applications" tooltip="You have 7 of 15 applications used" />
    );
    await noViolations(container);
  });
});

// ─── WorkloadGauge ────────────────────────────────────────────────────────────

describe("WorkloadGauge accessibility", () => {
  it("empty state (0/15) has no a11y violations", async () => {
    const { container } = render(
      <WorkloadGauge current={0} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("partial state (7/15) has no a11y violations", async () => {
    const { container } = render(
      <WorkloadGauge current={7} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("full state (15/15) has no a11y violations", async () => {
    const { container } = render(
      <WorkloadGauge current={15} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("org gauge (2/4) has no a11y violations", async () => {
    const { container } = render(
      <WorkloadGauge current={2} max={4} label="Org: stellar-org" />
    );
    await noViolations(container);
  });

  it("without a label has no a11y violations", async () => {
    const { container } = render(<WorkloadGauge current={3} max={15} />);
    await noViolations(container);
  });

  it("overflow (clamped) has no a11y violations", async () => {
    const { container } = render(
      <WorkloadGauge current={20} max={15} label="Global applications" />
    );
    await noViolations(container);
  });

  it("reports available capacity when usage is zero", () => {
    const { getByRole } = render(<WorkloadGauge current={0} max={4} label="Assignments" />);
    expect(getByRole("status").textContent).toBe("4 available.");
  });

  it("does not make a numeric claim when workload data is unavailable", () => {
    const { container, getByRole, queryByRole } = render(
      <WorkloadGauge current={null} max={4} label="Assignments" />
    );
    expect(getByRole("status").textContent).toBe("Workload data unavailable.");
    expect(queryByRole("progressbar")).toBeNull();
    expect(container.textContent).not.toContain("0/4");
  });

  it("states the amount over the limit", () => {
    const { getByRole } = render(<WorkloadGauge current={6} max={4} label="Assignments" />);
    expect(getByRole("status").textContent).toBe("2 over limit.");
  });
});

// ─── EventHistoryTable ────────────────────────────────────────────────────────

const SAMPLE_EVENTS: ContractEvent[] = [
  {
    id: "1",
    event_type: "application",
    org_id: "stellar-org",
    issue_id: "42",
    contributor: "GBXXX1ABCDEFGHIJKLMNO12345",
    tx_hash: "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56abcd",
    timestamp: "2026-06-01T10:00:00Z",
  },
  {
    id: "2",
    event_type: "assignment",
    org_id: "stellar-org",
    issue_id: "42",
    contributor: "GCYYY2PQRSTUVWXYZABCDE67890",
    tx_hash: "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56abcd",
    timestamp: "2026-06-02T11:30:00Z",
  },
  {
    id: "3",
    event_type: "completion",
    org_id: "meridian-dao",
    issue_id: "17",
    contributor: "GAZZZ3FGHIJKLMNOPQRST11111",
    tx_hash: "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56abcd",
    timestamp: "2026-06-03T09:00:00Z",
  },
  {
    id: "4",
    event_type: "revocation",
    org_id: "soroban-labs",
    issue_id: "55",
    contributor: "GDWWW4LMNOPQRSTUVWXYZ22222",
    tx_hash: "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56abcd",
    timestamp: "2026-06-04T14:00:00Z",
  },
  {
    id: "5",
    event_type: "withdrawn",
    org_id: "meridian-dao",
    issue_id: "20",
    contributor: "GBXXX1ABCDEFGHIJKLMNO12345",
    tx_hash: "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56abcd",
    timestamp: "2026-06-05T16:00:00Z",
  },
];

describe("EventHistoryTable accessibility", () => {
  it("with events has no a11y violations", async () => {
    const { container } = render(
      <MemoryRouter>
        <EventHistoryTable events={SAMPLE_EVENTS} />
      </MemoryRouter>
    );
    await noViolations(container);
  });

  it("empty state has no a11y violations", async () => {
    const { container } = render(
      <MemoryRouter>
        <EventHistoryTable events={[]} />
      </MemoryRouter>
    );
    await noViolations(container);
  });
});
