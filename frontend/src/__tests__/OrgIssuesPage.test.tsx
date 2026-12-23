/**
 * Tests for OrgIssuesPage — side-by-side issue comparison (closes #1450)
 *
 * Reproduction steps (manual):
 *   1. Open an organisation's issue list.
 *   2. Tick the checkbox next to issue A, B, then C.
 *      → The comparison panel appears with all three columns showing
 *        each issue's title (linked), status, and labels.
 *   3. Tick a fourth issue D.
 *      → A red message explains the three-issue limit; D is NOT added to
 *        the comparison panel.
 *   4. Navigate to page 2 (pagination).
 *      → The checkboxes for A, B, C are still ticked if they appear on
 *        page 2; the selection set is preserved.
 *   5. Navigate back to page 1.
 *      → A, B, C are still selected; the comparison panel is intact.
 *   6. Switch to a different organisation.
 *      → The comparison panel disappears; all selections are cleared.
 *
 * Edge-case: removing one selected issue clears the limit message and
 * allows a new issue to be added.
 */

import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React, { useState } from "react";

import {
  selectIssue,
  deselectIssue,
  getSelectedIssues,
  MAX_COMPARISON,
  OrgIssuesPage,
  IssueItem,
} from "../pages/OrgIssuesPage";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const makeIssue = (id: string, overrides: Partial<IssueItem> = {}): IssueItem => ({
  id,
  title: `Issue ${id}`,
  status: "open",
  labels: [],
  url: `https://example.com/issues/${id}`,
  ...overrides,
});

const PAGE_1: IssueItem[] = [
  makeIssue("1", { title: "Fix login bug", status: "open", labels: ["bug", "P1"] }),
  makeIssue("2", { title: "Add dark mode", status: "open", labels: ["feat"] }),
  makeIssue("3", { title: "Update docs",   status: "closed", labels: [] }),
  makeIssue("4", { title: "Refactor auth", status: "open", labels: ["refactor"] }),
];

const PAGE_2: IssueItem[] = [
  makeIssue("5", { title: "Perf tuning",   status: "open",   labels: ["perf"] }),
  makeIssue("6", { title: "Fix typo",      status: "closed", labels: [] }),
];

// ---------------------------------------------------------------------------
// Controlled harness — drives orgId and page from outside
// ---------------------------------------------------------------------------

const Harness: React.FC<{ initialOrg?: string }> = ({ initialOrg = "acme" }) => {
  const [orgId, setOrgId] = useState(initialOrg);
  const [page, setPage]   = useState(1);
  const issues = page === 1 ? PAGE_1 : PAGE_2;

  return (
    <>
      <button data-testid="go-page-1" onClick={() => setPage(1)}>Page 1</button>
      <button data-testid="go-page-2" onClick={() => setPage(2)}>Page 2</button>
      <button data-testid="switch-to-beta"  onClick={() => setOrgId("beta")}>Beta</button>
      <button data-testid="switch-to-acme"  onClick={() => setOrgId("acme")}>Acme</button>
      <OrgIssuesPage orgId={orgId} issues={issues} page={page} />
    </>
  );
};

// ---------------------------------------------------------------------------
// Pure helper tests
// ---------------------------------------------------------------------------

describe("selectIssue", () => {
  it("adds an id to an empty set", () => {
    const { next, limitReached } = selectIssue(new Set(), "1");
    expect(next.has("1")).toBe(true);
    expect(limitReached).toBe(false);
  });

  it("is idempotent for an already-selected id", () => {
    const { next, limitReached } = selectIssue(new Set(["1"]), "1");
    expect(next.size).toBe(1);
    expect(limitReached).toBe(false);
  });

  it("allows up to MAX_COMPARISON selections", () => {
    let set: Set<string> = new Set();
    for (let i = 0; i < MAX_COMPARISON; i++) {
      const result = selectIssue(set, String(i));
      expect(result.limitReached).toBe(false);
      set = result.next;
    }
    expect(set.size).toBe(MAX_COMPARISON);
  });

  it("blocks a selection beyond MAX_COMPARISON and leaves set unchanged", () => {
    const full = new Set(["1", "2", "3"]);
    const { next, limitReached } = selectIssue(full, "4");
    expect(limitReached).toBe(true);
    expect(next.has("4")).toBe(false);
    expect(next.size).toBe(MAX_COMPARISON);
  });

  it("does not mutate the input set", () => {
    const original = new Set(["1"]);
    selectIssue(original, "2");
    expect(original.size).toBe(1);
  });
});

describe("deselectIssue", () => {
  it("removes the id from the set", () => {
    const next = deselectIssue(new Set(["1", "2"]), "1");
    expect(next.has("1")).toBe(false);
    expect(next.has("2")).toBe(true);
  });

  it("is a no-op for an id not in the set", () => {
    const next = deselectIssue(new Set(["1"]), "99");
    expect(next.size).toBe(1);
  });

  it("does not mutate the input set", () => {
    const original = new Set(["1", "2"]);
    deselectIssue(original, "1");
    expect(original.size).toBe(2);
  });
});

describe("getSelectedIssues", () => {
  it("returns issues whose ids are in the set, in insertion order", () => {
    const issues = [makeIssue("a"), makeIssue("b"), makeIssue("c")];
    const ids = new Set(["c", "a"]);
    const result = getSelectedIssues(issues, ids);
    expect(result.map((i) => i.id)).toEqual(["c", "a"]);
  });

  it("skips ids not present in the issue list", () => {
    const issues = [makeIssue("a")];
    const result = getSelectedIssues(issues, new Set(["a", "ghost"]));
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("a");
  });

  it("returns empty array when nothing is selected", () => {
    expect(getSelectedIssues([makeIssue("a")], new Set())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Component tests
// ---------------------------------------------------------------------------

describe("OrgIssuesPage component", () => {
  it("renders the issue list", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    expect(screen.getByTestId("issue-row-1")).toBeInTheDocument();
    expect(screen.getByTestId("issue-row-2")).toBeInTheDocument();
  });

  it("shows empty state when issue list is empty", () => {
    render(<OrgIssuesPage orgId="acme" issues={[]} page={1} />);
    expect(screen.getByTestId("empty-issues")).toBeInTheDocument();
  });

  it("comparison panel is absent with no selections", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    expect(screen.queryByTestId("comparison-panel")).not.toBeInTheDocument();
  });

  it("selecting an issue shows the comparison panel", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    expect(screen.getByTestId("comparison-panel")).toBeInTheDocument();
    expect(screen.getByTestId("comparison-col-1")).toBeInTheDocument();
  });

  it("comparison panel shows status for each selected issue", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1")); // status: open
    fireEvent.click(screen.getByTestId("select-checkbox-3")); // status: closed
    expect(screen.getByTestId("comparison-status-1").textContent).toContain("open");
    expect(screen.getByTestId("comparison-status-3").textContent).toContain("closed");
  });

  it("comparison panel shows labels for each selected issue", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1")); // labels: bug, P1
    expect(screen.getByTestId("comparison-labels-1").textContent).toContain("bug");
    expect(screen.getByTestId("comparison-labels-1").textContent).toContain("P1");
  });

  it("comparison panel shows a dash for issues with no labels", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-3")); // no labels
    expect(screen.getByTestId("comparison-labels-3").textContent).toBe("—");
  });

  it("comparison panel links directly to the issue URL", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    expect(screen.getByTestId("comparison-link-1")).toHaveAttribute(
      "href",
      "https://example.com/issues/1",
    );
  });

  it("removing from comparison via the panel button deselects the issue", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    fireEvent.click(screen.getByTestId("deselect-btn-1"));
    expect(screen.queryByTestId("comparison-col-1")).not.toBeInTheDocument();
    expect(
      (screen.getByTestId("select-checkbox-1") as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("panel disappears when the last selected issue is removed", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    fireEvent.click(screen.getByTestId("deselect-btn-1"));
    expect(screen.queryByTestId("comparison-panel")).not.toBeInTheDocument();
  });

  // Acceptance criterion: a fourth selection explains the limit.
  it("selecting a fourth issue shows the limit message and does not add it", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    fireEvent.click(screen.getByTestId("select-checkbox-2"));
    fireEvent.click(screen.getByTestId("select-checkbox-3"));
    // Three selected — now try a fourth.
    fireEvent.click(screen.getByTestId("select-checkbox-4"));
    expect(screen.getByTestId("limit-message")).toBeInTheDocument();
    expect(screen.queryByTestId("comparison-col-4")).not.toBeInTheDocument();
    expect(
      (screen.getByTestId("select-checkbox-4") as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("removing one of three clears the limit message and allows a new selection", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    // Fill to the limit.
    ["1", "2", "3"].forEach((id) =>
      fireEvent.click(screen.getByTestId(`select-checkbox-${id}`)),
    );
    // Trigger limit message.
    fireEvent.click(screen.getByTestId("select-checkbox-4"));
    expect(screen.getByTestId("limit-message")).toBeInTheDocument();

    // Remove one to free a slot.
    fireEvent.click(screen.getByTestId("deselect-btn-1"));
    expect(screen.queryByTestId("limit-message")).not.toBeInTheDocument();

    // Now the fourth should be addable.
    fireEvent.click(screen.getByTestId("select-checkbox-4"));
    expect(screen.getByTestId("comparison-col-4")).toBeInTheDocument();
    expect(screen.queryByTestId("limit-message")).not.toBeInTheDocument();
  });

  // Acceptance criterion: selections survive pagination.
  it("selected ids persist when moving to page 2 and back", () => {
    render(<Harness />);
    // Select issues 1 and 2 on page 1.
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    fireEvent.click(screen.getByTestId("select-checkbox-2"));
    expect(screen.getByTestId("comparison-col-1")).toBeInTheDocument();

    // Go to page 2 — issues 1 & 2 are no longer in the visible list,
    // but the selection set is preserved.
    fireEvent.click(screen.getByTestId("go-page-2"));
    expect(screen.getByTestId("page-indicator").textContent).toBe("Page 2");
    // Page-2 issues 5 and 6 are visible; the checkboxes for 5 & 6 are unchecked.
    expect(
      (screen.getByTestId("select-checkbox-5") as HTMLInputElement).checked,
    ).toBe(false);
    // Comparison panel shows nothing for this page because 1 & 2 aren't rendered.
    expect(screen.queryByTestId("comparison-col-1")).not.toBeInTheDocument();

    // Select issue 5 on page 2 — total selected is now 3 (1, 2, 5).
    fireEvent.click(screen.getByTestId("select-checkbox-5"));
    expect(screen.getByTestId("comparison-col-5")).toBeInTheDocument();

    // Return to page 1 — issues 1 & 2 reappear and their checkboxes are checked.
    fireEvent.click(screen.getByTestId("go-page-1"));
    expect(
      (screen.getByTestId("select-checkbox-1") as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (screen.getByTestId("select-checkbox-2") as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.getByTestId("comparison-col-1")).toBeInTheDocument();
    expect(screen.getByTestId("comparison-col-2")).toBeInTheDocument();
  });

  // Acceptance criterion: changing organisation clears the comparison.
  it("switching org resets all selections and hides the comparison panel", () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("select-checkbox-1"));
    fireEvent.click(screen.getByTestId("select-checkbox-2"));
    expect(screen.getByTestId("comparison-panel")).toBeInTheDocument();

    // Switch to a different org.
    fireEvent.click(screen.getByTestId("switch-to-beta"));
    expect(screen.queryByTestId("comparison-panel")).not.toBeInTheDocument();
    expect(
      (screen.getByTestId("select-checkbox-1") as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("limit message is cleared when the org changes", () => {
    render(<Harness />);
    ["1", "2", "3"].forEach((id) =>
      fireEvent.click(screen.getByTestId(`select-checkbox-${id}`)),
    );
    fireEvent.click(screen.getByTestId("select-checkbox-4"));
    expect(screen.getByTestId("limit-message")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("switch-to-beta"));
    expect(screen.queryByTestId("limit-message")).not.toBeInTheDocument();
  });

  it("checkboxes reflect selection state via checked attribute", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    const cb = screen.getByTestId("select-checkbox-2") as HTMLInputElement;
    expect(cb.checked).toBe(false);
    fireEvent.click(cb);
    expect(cb.checked).toBe(true);
    fireEvent.click(cb);
    expect(cb.checked).toBe(false);
  });

  it("up to MAX_COMPARISON columns appear in the comparison panel", () => {
    render(<OrgIssuesPage orgId="acme" issues={PAGE_1} page={1} />);
    ["1", "2", "3"].forEach((id) =>
      fireEvent.click(screen.getByTestId(`select-checkbox-${id}`)),
    );
    const cols = screen.getAllByTestId(/^comparison-col-/);
    expect(cols).toHaveLength(MAX_COMPARISON);
  });
});
