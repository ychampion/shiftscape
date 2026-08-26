import { describe, expect, it } from "vitest";

import { createRiversideScenario, createRiversideWorld } from "../site/index.js";
import { applyWorldEvent, checkProposalFreshness, undoWorldEvent } from "./index.js";

describe("revision-bound physical world edits", () => {
  it("locks physical constraints atomically and makes the old proposal stale", () => {
    const scenario = createRiversideScenario();
    expect(scenario.constrainedWorld.revision).toBe(13);
    expect(scenario.constrainedWorld.gates.find((gate) => gate.id === "gate-b")?.state).toBe(
      "closed",
    );
    expect(scenario.constrainedWorld.lockedConstraints.map((constraint) => constraint.id)).toEqual([
      "constraint-gate-b-closed",
      "constraint-sidewalk-open",
    ]);
    expect(checkProposalFreshness(scenario.constrainedWorld, scenario.firstProposal)).toMatchObject(
      {
        fresh: false,
        expectedWorldRevision: 12,
        actualWorldRevision: 13,
      },
    );
    expect(
      checkProposalFreshness(scenario.constrainedWorld, scenario.recoveredProposal).fresh,
    ).toBe(true);
  });

  it("restores exact site values through guarded undo while advancing revision", () => {
    const scenario = createRiversideScenario();
    const undone = undoWorldEvent(scenario.constrainedWorld, scenario.appliedHumanEvent);
    expect(undone.revision).toBe(14);
    expect({ ...undone, revision: scenario.initialWorld.revision }).toEqual(scenario.initialWorld);
    expect(() => undoWorldEvent(undone, scenario.appliedHumanEvent)).toThrow(
      /requires revision 13/,
    );
  });

  it("rejects a stale world mutation without partial application", () => {
    const scenario = createRiversideScenario();
    expect(() => applyWorldEvent(scenario.constrainedWorld, scenario.humanConstraintEvent)).toThrow(
      /expected revision 12, received 13/,
    );
    expect(createRiversideWorld().lockedConstraints).toHaveLength(0);
  });

  it("rejects a second lock for the same physical target until the first is undone", () => {
    const scenario = createRiversideScenario();
    const contradictory = {
      id: "event-reopen-locked-gate-b",
      expectedWorldRevision: 13,
      actorId: "superintendent-maya-chen",
      occurredAt: "2026-08-27T05:01:00.000Z",
      summary: "Reopen Gate B.",
      changes: [
        {
          kind: "set_gate_state" as const,
          constraintId: "constraint-gate-b-open",
          gateId: "gate-b",
          state: "open" as const,
        },
      ],
    };

    expect(() => applyWorldEvent(scenario.constrainedWorld, contradictory)).toThrow(
      /Gate gate-b already has an active locked constraint/,
    );
    expect(scenario.constrainedWorld.gates.find((gate) => gate.id === "gate-b")?.state).toBe(
      "closed",
    );
    expect(scenario.constrainedWorld.lockedConstraints).toHaveLength(2);
  });
});
