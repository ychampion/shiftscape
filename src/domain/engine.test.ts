import { describe, expect, it } from "vitest";

import {
  cedarPointDock3Closure,
  cedarPointInitialPlan,
  cedarPointPlanningAgent,
  cedarPointSupervisor,
  cedarPointWorld,
  createCedarPointDemoEngine,
  createCedarPointReadyDraft,
  reconcileCedarPointPlan,
} from "../demo/cedarPoint.js";
import { detectConflicts } from "./conflicts.js";
import { ShiftEngine } from "./engine.js";
import { PlanSnapshotSchema, WorldSnapshotSchema } from "./schemas.js";
import type { DomainResult } from "./engine.js";

function unwrap<T>(result: DomainResult<T>): T {
  if (!result.ok) {
    throw new Error(`Expected success, received ${result.error.code}`);
  }
  return result.value;
}

function expectFailure<T>(result: DomainResult<T>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.code).toBe(code);
  }
}

function createReadyEngine(): ShiftEngine {
  const engine = createCedarPointDemoEngine();
  const readyDraft = createCedarPointReadyDraft(engine.plan.snapshot);
  const revised = unwrap(
    engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:52:00-04:00",
      plan: readyDraft,
      reason: "Move the overlapping staging task to Forklift 9.",
    }),
  );
  unwrap(
    engine.verifyAssumption({
      expectedWorldRevision: 1,
      expectedPlanRevision: revised.revision,
      actor: cedarPointSupervisor,
      occurredAt: "2026-09-15T21:55:00-04:00",
      assumptionId: "replacement-kit-on-site",
      evidence: "Dana scanned the B-17 belt and splice kit in the maintenance cage.",
    }),
  );
  expect(engine.assessPlan().status).toBe("ready");
  return engine;
}

async function createApprovedEngine(): Promise<ShiftEngine> {
  const engine = createReadyEngine();
  const request = unwrap(
    await engine.requestApproval({
      expectedWorldRevision: engine.world.revision,
      expectedPlanRevision: engine.plan.revision,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:57:00-04:00",
      note: "Ready for the night supervisor's review.",
    }),
  );
  unwrap(
    await engine.grantApproval({
      expectedWorldRevision: engine.world.revision,
      expectedPlanRevision: engine.plan.revision,
      actor: cedarPointSupervisor,
      occurredAt: "2026-09-15T21:58:00-04:00",
      requestId: request.id,
      note: "Approved after staffing and maintenance review.",
    }),
  );
  return engine;
}

describe("ShiftEngine revision safety", () => {
  it("returns structured stale failures and makes zero writes", () => {
    const engine = createCedarPointDemoEngine();
    const before = JSON.stringify(engine.exportState());

    const staleWorld = engine.replacePlan({
      expectedWorldRevision: 99,
      expectedPlanRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:50:00-04:00",
      plan: cedarPointInitialPlan,
      reason: "This command is stale.",
    });

    expectFailure(staleWorld, "revision_conflict");
    if (!staleWorld.ok) {
      expect(staleWorld.error).toEqual({
        code: "revision_conflict",
        resource: "world",
        expected: 99,
        actual: 1,
      });
    }
    expect(JSON.stringify(engine.exportState())).toBe(before);

    const stalePlan = engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 99,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:50:00-04:00",
      plan: cedarPointInitialPlan,
      reason: "This command has a stale plan revision.",
    });
    expectFailure(stalePlan, "revision_conflict");
    expect(JSON.stringify(engine.exportState())).toBe(before);

    const extraProperty = engine.applyWorldEvent({
      expectedWorldRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:45:00-04:00",
      event: cedarPointDock3Closure,
      unexpected: true,
    });
    expectFailure(extraProperty, "validation_failed");
    expect(JSON.stringify(engine.exportState())).toBe(before);
  });

  it("keeps snapshots and exported histories immutable", () => {
    const engine = createCedarPointDemoEngine();

    expect(Object.isFrozen(engine.world)).toBe(true);
    expect(Object.isFrozen(engine.world.snapshot.shift.people)).toBe(true);
    expect(Object.isFrozen(engine.plan.snapshot.tasks[0])).toBe(true);
    expect(Object.isFrozen(engine.exportState())).toBe(true);
  });
});

describe("conflict detection", () => {
  it("detects every required blocking conflict type", () => {
    const world = WorldSnapshotSchema.parse({
      ...cedarPointWorld,
      shift: {
        ...cedarPointWorld.shift,
        zones: cedarPointWorld.shift.zones.map((zone) => {
          if (zone.id === "dock-2") return { ...zone, capacity: 0 };
          if (zone.id === "dock-3") return { ...zone, closed: true, reachable: false };
          return zone;
        }),
      },
    });
    const plan = PlanSnapshotSchema.parse({
      ...cedarPointInitialPlan,
      tasks: cedarPointInitialPlan.tasks.map((task) => {
        if (task.id === "stage-dock-3") {
          return { ...task, assigneeIds: ["staff-02"] };
        }
        if (task.id === "lockout-b17") {
          return {
            ...task,
            requiredSkills: ["hazmat"],
            requiredCheckpointIds: ["missing-checkpoint"],
            dependsOnTaskIds: ["replace-b17"],
          };
        }
        if (task.id === "dispatch-dock-5") {
          return { ...task, endAt: "2026-09-16T02:30:00-04:00" };
        }
        return task;
      }),
    });
    const created = unwrap(
      ShiftEngine.create({
        world,
        plan,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:45:00-04:00",
      }),
    );
    const codes = new Set(detectConflicts(created.world, created.plan).map((item) => item.code));

    expect([...codes]).toEqual(
      expect.arrayContaining([
        "duplicate_person_booking",
        "duplicate_asset_booking",
        "closed_zone",
        "unreachable_zone",
        "zone_capacity_exceeded",
        "dependency_timing",
        "missing_required_skill",
        "missing_required_checkpoint",
        "deadline_breach",
        "unverified_critical_assumption",
      ]),
    );
  });

  it("seeds a clear double-booked forklift conflict", () => {
    const engine = createCedarPointDemoEngine();
    const shift = engine.world.snapshot.shift;
    const duplicate = engine
      .assessPlan()
      .conflicts.find((item) => item.code === "duplicate_asset_booking");

    expect(shift).toMatchObject({
      siteName: "Cedar Point Distribution",
      startAt: "2026-09-15T22:00:00-04:00",
      endAt: "2026-09-16T06:00:00-04:00",
    });
    expect(shift.people).toHaveLength(12);
    expect(shift.zones.map((zone) => zone.id)).toEqual(
      expect.arrayContaining(["dock-2", "dock-3", "dock-5"]),
    );
    expect(shift.assets.find((asset) => asset.id === "sorter-b17")?.name).toBe("Sorter belt B-17");
    expect(shift.people.find((person) => person.id === "staff-04")?.availability).toEqual([
      {
        startAt: "2026-09-15T23:00:00-04:00",
        endAt: "2026-09-16T01:00:00-04:00",
      },
    ]);
    expect(shift.demands[0]).toMatchObject({ quantity: 48, deadline: "2026-09-16T02:00:00-04:00" });
    expect(duplicate?.message).toContain("Forklift 7 is double-booked");
    expect(duplicate?.taskIds).toEqual(["stage-dock-2", "stage-dock-3"]);
  });
});

describe("rehearsal", () => {
  it("is deterministic for identical world, plan, scenario, and seed", () => {
    const engine = createCedarPointDemoEngine();
    const command = {
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      scenario: {
        id: "late-parts",
        name: "Replacement kit arrives ten minutes late",
        disruptions: [
          { type: "task_delay" as const, taskId: "replace-b17", delayMinutes: 10 },
          { type: "zone_closure" as const, zoneId: "dock-5", atMinute: 225 },
        ],
      },
      seed: 42,
    };
    const before = engine.stateStamp;

    const first = unwrap(engine.rehearse(command));
    const second = unwrap(engine.rehearse(command));

    expect(second).toEqual(first);
    expect(first.trace).toHaveLength(cedarPointInitialPlan.tasks.length);
    expect(first.metrics.taskCount).toBe(8);
    expect(Object.isFrozen(first.trace)).toBe(true);
    expect(engine.stateStamp).toEqual(before);
  });
});

describe("human verification and approval", () => {
  it("gates a critical assumption on human evidence", async () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:52:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "Resolve the forklift overlap.",
      }),
    );
    const evidenceRevision = unwrap(
      engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:53:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: "scan-b17-kit",
          summary: "Warehouse scan shows the B-17 kit in the maintenance cage.",
          sourceUri: "https://example.invalid/evidence/scan-b17-kit",
        },
      }),
    );
    expect(evidenceRevision.snapshot.assumptions[0]).toMatchObject({
      status: "unverified",
      evidence: [{ id: "scan-b17-kit", attachedBy: cedarPointPlanningAgent }],
    });
    const blockedRequest = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:54:00-04:00",
      note: "Attempt before verification.",
    });
    expectFailure(blockedRequest, "plan_not_ready");
    if (!blockedRequest.ok && blockedRequest.error.code === "plan_not_ready") {
      expect(blockedRequest.error.conflicts.map((item) => item.code)).toContain(
        "unverified_critical_assumption",
      );
    }

    const beforeAgentAttempt = engine.stateStamp;
    const agentAttempt = engine.verifyAssumption({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:55:00-04:00",
      assumptionId: "replacement-kit-on-site",
      evidence: "Agent inference is not human evidence.",
    });
    expectFailure(agentAttempt, "human_verification_required");
    expect(engine.stateStamp).toEqual(beforeAgentAttempt);

    const verified = unwrap(
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T21:56:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: "Dana scanned the replacement belt and splice kit.",
      }),
    );

    expect(verified.revision).toBe(4);
    expect(engine.assessPlan().status).toBe("ready");
  });

  it("lets agents request approval but only a human approve the exact fingerprint", async () => {
    const engine = createReadyEngine();
    const request = unwrap(
      await engine.requestApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:57:00-04:00",
        note: "Agent requests review.",
      }),
    );
    expect(request.planDigest).toMatch(/^[a-f0-9]{64}$/);

    const beforeAgentGrant = engine.stateStamp;
    const agentGrant = await engine.grantApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:58:00-04:00",
      requestId: request.id,
      note: "An agent must not approve.",
    });
    expectFailure(agentGrant, "human_approval_required");
    expect(engine.stateStamp).toEqual(beforeAgentGrant);

    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:59:00-04:00",
        plan: engine.plan.snapshot,
        reason: "Republish the reviewed content as a new immutable plan revision.",
      }),
    );
    const oldFingerprint = await engine.grantApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointSupervisor,
      occurredAt: "2026-09-15T22:00:00-04:00",
      requestId: request.id,
      note: "Old requests cannot approve a new revision.",
    });
    expectFailure(oldFingerprint, "approval_request_stale");

    const currentRequest = unwrap(
      await engine.requestApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:01:00-04:00",
        note: "Request approval for the exact new revision.",
      }),
    );
    const approval = unwrap(
      await engine.grantApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:02:00-04:00",
        requestId: currentRequest.id,
        note: "Human approval for this exact fingerprint.",
      }),
    );

    expect(approval).toMatchObject({
      worldRevision: 1,
      planRevision: 4,
      planDigest: currentRequest.planDigest,
      approvedBy: cedarPointSupervisor,
    });
    expect(engine.assessPlan().status).toBe("approved");
  });
});

describe("briefing, world changes, reconciliation, and undo", () => {
  it("invalidates an approved briefing after Dock 3 closes and reconciles to the new world", async () => {
    const engine = await createApprovedEngine();
    const command = { expectedWorldRevision: 1, expectedPlanRevision: 3 };
    const first = unwrap(await engine.generateBriefing(command));
    const second = unwrap(await engine.generateBriefing(command));
    expect(second).toEqual(first);
    expect(first.renderedText).toContain("dispatch all 48 outbound pallets");
    expect(first.objective).toBe(engine.plan.snapshot.objective);

    const changed = unwrap(
      engine.applyWorldEvent({
        expectedWorldRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:45:00-04:00",
        event: cedarPointDock3Closure,
      }),
    );
    expect(changed.revision).toBe(2);
    expect(engine.plan.revision).toBe(3);
    expect(engine.assessPlan().status).toBe("stale");

    const staleBriefing = await engine.generateBriefing({
      expectedWorldRevision: 2,
      expectedPlanRevision: 3,
    });
    expectFailure(staleBriefing, "plan_stale");

    const reconciled = unwrap(
      reconcileCedarPointPlan(engine, cedarPointPlanningAgent, "2026-09-15T22:48:00-04:00"),
    );
    expect(reconciled.worldRevision).toBe(2);
    expect(reconciled.snapshot.tasks.some((task) => task.zoneId === "dock-3")).toBe(false);
    expect(engine.assessPlan().status).toBe("ready");

    const invalidatedApproval = await engine.generateBriefing({
      expectedWorldRevision: 2,
      expectedPlanRevision: reconciled.revision,
    });
    expectFailure(invalidatedApproval, "approval_required");
  });

  it("undoes the latest reversible change by appending a compensating plan revision", () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:52:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "Resolve the forklift overlap.",
      }),
    );

    const undone = unwrap(
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T21:53:00-04:00",
        targetChangeId: "activity-2",
      }),
    );

    expect(undone).toMatchObject({
      activityId: "activity-2",
      label: "Resolve the forklift overlap.",
      kind: "plan",
      restoredAsRevision: 3,
    });
    expect(engine.planHistory).toHaveLength(3);
    expect(engine.planHistory[1]?.snapshot.tasks[1]?.assetIds).toEqual(["forklift-9"]);
    expect(engine.plan.snapshot.tasks[1]?.assetIds).toEqual(["forklift-7"]);
    expect(engine.activityLedger).toHaveLength(3);
    expect(engine.activityLedger[2]?.compensatesActivityId).toBe("activity-2");
  });

  it("rejects exact-target undo when the active plan basis is stale and makes zero writes", () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:52:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "Resolve the forklift overlap.",
      }),
    );
    unwrap(
      engine.applyWorldEvent({
        expectedWorldRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:45:00-04:00",
        event: cedarPointDock3Closure,
      }),
    );
    const before = JSON.stringify(engine.exportState());

    const result = engine.undoLatest({
      expectedWorldRevision: 2,
      expectedPlanRevision: 2,
      actor: cedarPointSupervisor,
      occurredAt: "2026-09-15T22:46:00-04:00",
      targetChangeId: "activity-2",
    });

    expectFailure(result, "plan_stale");
    if (!result.ok) {
      expect(result.error).toEqual({
        code: "plan_stale",
        planWorldRevision: 1,
        currentWorldRevision: 2,
      });
    }
    expect(JSON.stringify(engine.exportState())).toBe(before);
  });

  it("round-trips all state and preserves undo behavior", async () => {
    const engine = await createApprovedEngine();
    unwrap(
      engine.applyWorldEvent({
        expectedWorldRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:45:00-04:00",
        event: cedarPointDock3Closure,
      }),
    );
    unwrap(reconcileCedarPointPlan(engine, cedarPointPlanningAgent, "2026-09-15T22:48:00-04:00"));
    const serialized = JSON.parse(JSON.stringify(engine.exportState())) as unknown;
    const hydrated = unwrap(await ShiftEngine.hydrate(serialized));

    expect(hydrated.exportState()).toEqual(engine.exportState());
    expect(hydrated.approvalRequests).toHaveLength(1);
    expect(hydrated.approvals).toHaveLength(1);
    expect(Object.isFrozen(hydrated.world.snapshot)).toBe(true);

    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      approvalRequests: { planDigest: string }[];
    };
    const persistedRequest = tampered.approvalRequests[0];
    if (!persistedRequest) throw new Error("Expected a persisted approval request.");
    persistedRequest.planDigest = "0".repeat(64);
    expectFailure(await ShiftEngine.hydrate(tampered), "validation_failed");

    const beforeLedgerLength = hydrated.activityLedger.length;
    const latest = hydrated.getLatestReversiblePlanChange();
    expect(latest?.activityId).toBe("activity-7");
    const wrongTarget = hydrated.undoLatest({
      expectedWorldRevision: 2,
      expectedPlanRevision: 4,
      actor: cedarPointSupervisor,
      occurredAt: "2026-09-15T22:49:00-04:00",
      targetChangeId: "activity-3",
    });
    expectFailure(wrongTarget, "target_change_mismatch");
    expect(hydrated.activityLedger).toHaveLength(beforeLedgerLength);

    const undone = unwrap(
      hydrated.undoLatest({
        expectedWorldRevision: 2,
        expectedPlanRevision: 4,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:50:00-04:00",
        targetChangeId: "activity-7",
      }),
    );

    expect(undone.kind).toBe("plan");
    expect(hydrated.world.revision).toBe(2);
    expect(hydrated.plan.revision).toBe(5);
    expect(hydrated.plan.snapshot.assumptions[0]?.status).toBe("verified");
    expect(hydrated.assessPlan().status).toBe("blocked");
    expect(
      hydrated.worldHistory[1]?.snapshot.shift.zones.find((zone) => zone.id === "dock-3"),
    ).toMatchObject({ closed: true, reachable: false });
    expect(hydrated.activityLedger).toHaveLength(beforeLedgerLength + 1);
    expect(hydrated.approvals).toHaveLength(1);
  });
});
