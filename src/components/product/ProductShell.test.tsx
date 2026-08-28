import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductShell } from "./ProductShell";
import type { ProductShellProps } from "./types";

afterEach(cleanup);

function createFixture() {
  const handlers = {
    copyPrompt: vi.fn(),
    inspect: vi.fn(),
    nextAction: vi.fn(),
    replan: vi.fn(),
    inspectWorldChange: vi.fn(),
    seek: vi.fn(),
    playPause: vi.fn(),
    stepBackward: vi.fn(),
    stepForward: vi.fn(),
    speedChange: vi.fn(),
    setGate: vi.fn(),
    setSidewalk: vi.fn(),
    changeBarrier: vi.fn(),
    commitBarrier: vi.fn(),
    changeNote: vi.fn(),
    beginPlacement: vi.fn(),
    cancelPlacement: vi.fn(),
    fieldCondition: vi.fn(),
    fieldAccess: vi.fn(),
    fieldNote: vi.fn(),
    focusFieldQuestion: vi.fn(),
    submitFieldQuestion: vi.fn(),
    approve: vi.fn(),
    openBriefing: vi.fn(),
    undo: vi.fn(),
    closeBriefing: vi.fn(),
    copyBriefing: vi.fn(),
    closeInspector: vi.fn(),
    dismissGuide: vi.fn(),
  };

  const props = {
    header: {
      siteName: "Riverside Medical Center",
      operationLabel: "East-wing concrete pour",
      shiftWindowLabel: "05:30–10:45",
      connectionState: "live",
      connectionLabel: "Live room",
      revisions: {
        worldRevision: 3,
        planRevision: 2,
        statusLabel: "Replan required",
        statusTone: "critical",
        updatedLabel: "just now",
      },
    },
    webMcp: {
      availability: "ready",
      label: "Ready",
      detail: "Codex can read and act through the tools registered by this page.",
      exactPrompt: "Read the live site, rehearse the pour, and propose a safer route plan.",
      registeredToolCount: 8,
      browserHint: "Connected through a WebMCP-capable browser.",
    },
    webMcpActions: {
      onCopyPrompt: handlers.copyPrompt,
      onOpenInspector: handlers.inspect,
    },
    decision: {
      eyebrow: "Shift outcome",
      outcomeLabel: "Proposal invalidated",
      outcomeSummary: "The superintendent changed the live site after the proposal was created.",
      outcomeTone: "critical",
      signals: [
        { id: "conflicts", label: "Critical conflicts", value: "2", tone: "critical" },
        { id: "queue", label: "Queue exposure", value: "11 min", tone: "warning" },
      ],
      nextAction: {
        label: "Read W3 and replan",
        detail: "The agent must ground a new proposal in the current site revision.",
        controlId: "replan-control",
        pending: false,
        disabled: false,
        onAction: handlers.nextAction,
      },
    },
    metrics: {
      baselineLabel: "Baseline",
      proposalLabel: "Revised plan",
      proposalAvailable: true,
      items: [
        {
          id: "conflict-count",
          label: "Conflicts",
          baseline: { value: "7" },
          proposal: { value: "1" },
          deltaLabel: "6 fewer",
          trend: "improved",
        },
        {
          id: "turnaround",
          label: "Average turnaround",
          baseline: { value: "34", unit: "min" },
          proposal: { value: "22", unit: "min" },
          deltaLabel: "12 min faster",
          trend: "improved",
        },
      ],
    },
    timeline: {
      minimum: 0,
      maximum: 315,
      current: 55,
      step: 1,
      startLabel: "05:30",
      currentLabel: "06:25",
      endLabel: "10:45",
      ariaValueText: "06:25, 55 minutes into the shift",
      isPlaying: false,
      speed: 2,
      speedOptions: [
        { value: 1, label: "1×" },
        { value: 2, label: "2×" },
      ],
      onSeek: handlers.seek,
      onPlayPause: handlers.playPause,
      onStepBackward: handlers.stepBackward,
      onStepForward: handlers.stepForward,
      onSpeedChange: handlers.speedChange,
    },
    constraints: {
      gateB: {
        id: "gate-b-control",
        label: "Gate B",
        state: "open",
        locked: false,
        detail: "Control truck entry at the east gate.",
        pending: false,
        onSetState: handlers.setGate,
      },
      publicSidewalk: {
        id: "sidewalk-control",
        label: "Public sidewalk",
        access: "closed",
        locked: false,
        detail: "Maintain the public path along River Street.",
        pending: false,
        onSetAccess: handlers.setSidewalk,
      },
      barrier: {
        id: "barrier-control",
        label: "East barrier",
        value: 4,
        minimum: 0,
        maximum: 10,
        step: 1,
        positionLabel: "4.0 m north",
        locked: false,
        detail: "Move the barrier clear of the turning envelope.",
        pending: false,
        onPositionChange: handlers.changeBarrier,
        onCommitPosition: handlers.commitBarrier,
      },
      spatialNote: {
        id: "spatial-note-control",
        label: "Spatial note",
        value: "Soft ground — no truck access",
        maximumLength: 160,
        placementLabel: "Select a point in the live site",
        isPlacing: false,
        detail: "Pin a surveyed field condition to the site.",
        pending: false,
        onValueChange: handlers.changeNote,
        onBeginPlacement: handlers.beginPlacement,
        onCancelPlacement: handlers.cancelPlacement,
      },
    },
    approval: {
      state: "ready",
      planLabel: "Revised pour sequence P2",
      statusLabel: "Ready for superintendent review",
      summary: "The revised rehearsal respects all locked site constraints.",
      checklist: ["Current world revision", "Rehearsal complete", "No critical conflicts"],
      disabledReason: "",
      approvedByLabel: "Approved by Morgan Lee",
      onApprove: handlers.approve,
      onOpenBriefing: handlers.openBriefing,
    },
    exactUndo: {
      available: true,
      label: "Undo the last committed world change",
      detail: "Restores exact pre-event geometry and constraints.",
      pending: false,
      onUndo: handlers.undo,
    },
    briefingDrawer: {
      open: false,
      briefing: {
        title: "East-wing pour briefing",
        shiftWindowLabel: "05:30–10:45",
        objective: "Complete the east-wing slab pour while keeping emergency access clear.",
        arrivalSequence: ["Truck 01 · Gate A · 05:42"],
        siteControls: ["Gate B remains closed"],
        stopWorkTriggers: ["Worker enters truck turning envelope"],
        approvalLabel: "Approved by Morgan Lee",
        revisionLabel: "W3 · P2",
      },
      onClose: handlers.closeBriefing,
      onCopyBriefing: handlers.copyBriefing,
    },
    inspectorDrawer: {
      open: false,
      registeredToolNames: ["read_shift_context", "run_shift_rehearsal"],
      toolCalls: [],
      auditRecords: [],
      fingerprintFields: [],
      onClose: handlers.closeInspector,
    },
    guide: {
      visible: true,
      steps: [
        {
          id: "guide-read",
          controlId: "replan-control",
          label: "Re-ground",
          detail: "Read the current site",
          state: "current",
        },
        {
          id: "guide-constraint",
          controlId: "gate-b-control",
          label: "Set reality",
          detail: "Lock a field condition",
          state: "upcoming",
        },
      ],
      onDismiss: handlers.dismissGuide,
    },
    liveMessage: "Proposal rejected because the world advanced to revision 3.",
    canvas: <div data-testid="spatial-canvas">3D site</div>,
    staleProposal: {
      proposalLabel: "Agent proposal",
      proposalWorldRevision: 2,
      currentWorldRevision: 3,
      rejectionSummary: "Gate B was locked closed after the proposal was generated.",
      changedRealityLabel: "Gate B · closed and locked",
      replanLabel: "Read W3 and replan",
      pending: false,
      onReadWorldAndReplan: handlers.replan,
      onInspectWorldChange: handlers.inspectWorldChange,
    },
  } satisfies ProductShellProps;

  return { handlers, props };
}

describe("ProductShell", () => {
  it("keeps the latest WebMCP page effect visible without opening the planning panel", () => {
    const { props } = createFixture();
    const activitySummary = "The Riverside live site is at W12/P4.";

    render(
      <ProductShell
        {...props}
        decision={{
          ...props.decision,
          signals: [
            ...props.decision.signals,
            {
              id: "agent-activity",
              label: "Current WebMCP effect",
              value: activitySummary,
              tone: "positive",
            },
          ],
        }}
      />,
    );

    expect(screen.getAllByText(activitySummary)[0]).toBeVisible();
  });

  it("keeps the live spatial product central and exposes truthful WebMCP controls", () => {
    const { handlers, props } = createFixture();
    render(<ProductShell {...props} />);

    expect(screen.getByTestId("spatial-canvas")).toBeInTheDocument();
    expect(screen.getByText("Riverside Medical Center")).toBeInTheDocument();
    expect(screen.getAllByText("W3").length).toBeGreaterThan(0);
    expect(screen.getByText("P2")).toBeInTheDocument();
    expect(screen.getByText("The site changed. This plan cannot run.")).toBeInTheDocument();
    expect(screen.getByText(/Planning and rehearsal aid/)).toBeInTheDocument();

    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "Read W3 and replan" }),
    );
    expect(handlers.replan).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByText("WebMCP").closest("summary")!);
    fireEvent.click(screen.getByRole("button", { name: "Copy exact prompt" }));
    expect(handlers.copyPrompt).toHaveBeenCalledWith(props.webMcp.exactPrompt);
  });

  it("routes direct human field edits to controlled callbacks", () => {
    const { handlers, props } = createFixture();
    render(<ProductShell {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Site reality" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep closed" }));
    expect(handlers.setGate).toHaveBeenCalledWith("closed");

    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(handlers.setSidewalk).toHaveBeenCalledWith("open");

    fireEvent.change(screen.getByRole("slider", { name: "Barrier position" }), {
      target: { value: "7" },
    });
    expect(handlers.changeBarrier).toHaveBeenCalledWith(7);

    fireEvent.click(screen.getByRole("button", { name: "Commit position" }));
    expect(handlers.commitBarrier).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Place on site" }));
    expect(handlers.beginPlacement).toHaveBeenCalledOnce();
  });

  it("opens an agent field question as an explicit human-only site decision", () => {
    const { handlers, props } = createFixture();
    render(
      <ProductShell
        {...props}
        constraints={{
          ...props.constraints,
          fieldQuestion: {
            id: "field-question-1",
            kind: "ground_condition",
            question: "Can concrete trucks cross this ground tomorrow morning?",
            targetLabel: "North staging shoulder",
            condition: "firm",
            vehicleAccess: "open",
            note: "Probe test complete at 16:30.",
            maximumNoteLength: 240,
            pending: false,
            onConditionChange: handlers.fieldCondition,
            onVehicleAccessChange: handlers.fieldAccess,
            onNoteChange: handlers.fieldNote,
            onFocus: handlers.focusFieldQuestion,
            onSubmit: handlers.submitFieldQuestion,
          },
        }}
      />,
    );

    expect(screen.getByText("Agent needs field truth")).toBeVisible();
    expect(screen.getByText(/agent cannot answer this/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Focus location" }));
    fireEvent.click(screen.getByRole("button", { name: "No truck access" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock answer into site" }));
    expect(handlers.focusFieldQuestion).toHaveBeenCalledOnce();
    expect(handlers.fieldAccess).toHaveBeenCalledWith("closed");
    expect(handlers.submitFieldQuestion).toHaveBeenCalledOnce();
  });

  it("removes human controls from the agent companion surface", () => {
    const { props } = createFixture();
    render(<ProductShell {...props} workspaceRole="agent" />);

    expect(screen.getByText("Agent companion")).toBeVisible();
    expect(screen.getByText(/no human approval authority/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Site reality" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approval" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve rehearsed plan" }),
    ).not.toBeInTheDocument();
  });

  it("renders comparison values supplied by the simulation projection", () => {
    const { props } = createFixture();
    render(<ProductShell {...props} />);

    expect(screen.getByLabelText("Baseline: 34 min")).toHaveTextContent("34min");
    expect(screen.getByLabelText("Revised plan: 22 min")).toHaveTextContent("22min");
    expect(screen.getByText("12 min faster")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Re-ground/ })).not.toBeInTheDocument();
  });
});
