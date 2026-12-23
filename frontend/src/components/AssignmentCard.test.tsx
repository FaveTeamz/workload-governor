import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AssignmentCard } from "./AssignmentCard";

afterEach(() => vi.restoreAllMocks());

describe("AssignmentCard shareable summary", () => {
  it("previews and copies a plain text summary with the supplied public issue link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(
      <AssignmentCard
        org="stellar-org"
        issueId="42"
        title="Fix the grant flow"
        contributor="GPRIVATEWALLETKEY"
        status="assigned"
        issueUrl="https://github.com/stellar-org/repo/issues/42"
      />,
    );

    const preview = screen.getByLabelText("Assignment summary preview");
    expect(preview).toHaveTextContent("Organization: stellar-org");
    expect(preview).toHaveTextContent("Issue: #42");
    expect(preview).toHaveTextContent("Status: Assigned");
    expect(preview).toHaveTextContent("Link: https://github.com/stellar-org/repo/issues/42");
    expect(preview).not.toHaveTextContent("GPRIVATEWALLETKEY");
    fireEvent.click(screen.getByRole("button", { name: "Copy summary" }));
    expect(writeText).toHaveBeenCalledWith(preview.textContent);
    expect(await screen.findByRole("button", { name: "Copied summary" })).toBeInTheDocument();
  });

  it("builds an organization-specific link when no optional issue URL is provided", () => {
    render(
      <AssignmentCard
        org="team/example"
        issueId="7"
        title="Add tests"
        contributor="GWALLET_METADATA"
        status="completed"
      />,
    );
    const preview = screen.getByLabelText("Assignment summary preview");
    expect(preview).toHaveTextContent("Link: /orgs/team%2Fexample/issues/7");
    expect(preview).toHaveTextContent("Status: Completed");
    expect(preview).not.toHaveTextContent("GWALLET_METADATA");
  });
});
