import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "./App";

afterEach(() => cleanup());

function clickButton(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function reachInitialReadyState() {
  clickButton(/^Run rehearsal$/);
  expect(
    screen.getByRole("heading", { name: "Forklift 12 is double-booked at 22:30" }),
  ).toBeVisible();

  clickButton(/^Resolve forklift conflict$/);
  expect(screen.getByText("Reassigned")).toBeVisible();

  clickButton(/^Run rehearsal again$/);
  expect(
    screen.getByRole("heading", {
      name: "Rehearsal completed with zero blocking conflicts",
    }),
  ).toBeVisible();
}

function reachStaleApprovalRejection(note: string) {
  reachInitialReadyState();

  const approvalNote = screen.getByRole("textbox", { name: "Note for the operating record" });
  fireEvent.change(approvalNote, { target: { value: note } });

  const blockedApproval = screen.getByRole("button", { name: "Approve plan as Jordan Lee" });
  expect(blockedApproval).toBeDisabled();
  expect(blockedApproval).toHaveAccessibleDescription(
    "Process the queued Dock 3 operating update before signing the rehearsal.",
  );

  clickButton(/^Trigger Dock 3 closure$/);
  clickButton(/^Attempt approval as Jordan Lee$/);
}

describe("Shiftscape product shell", () => {
  it("runs the seeded revision-safe shift flow through a clean operational briefing", async () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: "Cedar Point Distribution", level: 1 }),
    ).toBeVisible();
    expect(screen.getByRole("list", { name: "Plan R04 shift timeline" })).toBeVisible();
    expect(screen.getByText("Potential collision")).toBeVisible();

    reachStaleApprovalRejection("Confirm west apron marshal before carrier arrival.");

    const staleGate = await screen.findByRole("region", { name: "Approval rejected" });
    expect(within(staleGate).getByText("No approval was recorded.")).toBeVisible();
    expect(
      within(staleGate).getByRole("table", {
        name: "Plan R04 assumptions compared with current Snapshot S19 conditions",
      }),
    ).toBeVisible();
    expect(within(staleGate).getByText("Open through 02:00")).toBeVisible();
    expect(within(staleGate).getByText("Closed from 00:35")).toBeVisible();

    clickButton(/^Reconcile as Plan R05$/);

    expect(screen.getByText("Plan R05", { selector: ".canvas-heading .eyebrow" })).toBeVisible();
    expect(screen.getAllByText("R05 redline")).toHaveLength(2);
    expect(screen.getByText("Unload priority produce at Dock 3")).toBeVisible();
    expect(screen.getByText("Unload priority produce at Dock 2")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Note for the operating record" })).toHaveValue(
      "Confirm west apron marshal before carrier arrival.",
    );

    clickButton(/^Run revised rehearsal$/);
    clickButton(/^Approve plan as Jordan Lee$/);

    expect(
      screen.getByRole("heading", { name: "Plan R05 is cleared for operations" }),
    ).toBeVisible();

    clickButton(/^Open operational briefing$/);

    expect(
      screen.getByRole("heading", { name: "Cedar Point Distribution · Night shift" }),
    ).toBeVisible();
    expect(screen.getByText("Revision chain certified")).toBeVisible();
    expect(screen.getByText("Confirm west apron marshal before carrier arrival.")).toBeVisible();
    expect(screen.getByText("Unload priority produce at Dock 2")).toBeVisible();
    expect(screen.queryByText("R05 redline")).not.toBeInTheDocument();

    clickButton(/^Reset scenario$/);

    expect(screen.getByText("Potential collision")).toBeVisible();
    expect(screen.getByRole("button", { name: "Run rehearsal" })).toBeEnabled();
  });

  it("moves focus to the stale gate, announces the rejection, and preserves the note", async () => {
    render(<App />);

    reachStaleApprovalRejection("Keep the safety huddle at 22:00.");

    const staleGate = await screen.findByRole("region", { name: "Approval rejected" });
    await waitFor(() => expect(staleGate).toHaveFocus());

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Approval rejected. No approval was recorded.",
    );
    expect(screen.getByRole("textbox", { name: "Note for the operating record" })).toHaveValue(
      "Keep the safety huddle at 22:00.",
    );
    expect(within(staleGate).getByText("No approval was recorded.")).toBeVisible();
  });

  it("keeps the secondary views explicit and explains why briefing is blocked", () => {
    render(<App />);

    clickButton(/^Briefing$/);
    expect(
      screen.getByRole("heading", {
        name: "A clean operational briefing requires human approval",
      }),
    ).toBeVisible();

    clickButton(/^Activity$/);
    expect(screen.getByRole("heading", { name: "Shift activity" })).toBeVisible();
    expect(screen.getByText("Atlas · planning agent")).toBeVisible();

    clickButton(/^Rehearsal$/);
    expect(screen.getByRole("heading", { name: "Shift timeline" })).toBeVisible();
  });
});
