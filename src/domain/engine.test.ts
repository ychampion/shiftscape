import { describe, expect, it } from "vitest";

import {
  cedarPointDock3Closure,
  cedarPointInitialPlan,
  cedarPointPlanningAgent,
  cedarPointRehearsalPolicy,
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
  expect(engine.assessPlan()).toMatchObject({
    status: "rehearsal_required",
    rehearsalFailureReason: "missing",
  });
  return engine;
}

async function createApprovedEngine(): Promise<ShiftEngine> {
  const engine = createReadyEngine();
  await recordBaselineRehearsal(engine, "2026-09-15T21:56:00-04:00");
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

async function recordBaselineRehearsal(
  engine: ShiftEngine,
  occurredAt: string,
  actor = cedarPointPlanningAgent,
) {
  return unwrap(
    await engine.rehearse({
      expectedWorldRevision: engine.world.revision,
      expectedPlanRevision: engine.plan.revision,
      actor,
      occurredAt,
      scenario: engine.rehearsalPolicy.scenario,
      seed: engine.rehearsalPolicy.seed,
    }),
  );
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

  it("rejects plan revisions that weaken server-owned safety obligations with zero writes", () => {
    const unsafePlans = [
      {
        expectedViolation: {
          kind: "critical_assumption",
          assumptionId: "replacement-kit-on-site",
          issue: "missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: [],
        }),
      },
      {
        expectedViolation: {
          kind: "critical_assumption",
          assumptionId: "replacement-kit-on-site",
          issue: "demoted",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: cedarPointInitialPlan.assumptions.map((assumption) => ({
            ...assumption,
            critical: false,
          })),
        }),
      },
      {
        expectedViolation: {
          kind: "critical_assumption",
          assumptionId: "replacement-kit-on-site",
          issue: "modified",
          field: "text",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: cedarPointInitialPlan.assumptions.map((assumption) => ({
            ...assumption,
            text: "The break-room coffee order is ready.",
          })),
        }),
      },
      {
        expectedViolation: {
          kind: "checkpoint",
          checkpointId: "maintenance-safety-brief",
          issue: "missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          checkpoints: [],
        }),
      },
      {
        expectedViolation: {
          kind: "checkpoint",
          checkpointId: "maintenance-safety-brief",
          issue: "modified",
          field: "label",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          checkpoints: cedarPointInitialPlan.checkpoints.map((checkpoint) => ({
            ...checkpoint,
            label: "Coffee station checked",
          })),
        }),
      },
      {
        expectedViolation: {
          kind: "task",
          taskId: "replace-b17",
          issue: "missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.filter((task) => task.id !== "replace-b17"),
        }),
      },
      {
        expectedViolation: {
          kind: "task_relationship",
          taskId: "replace-b17",
          relationship: "checkpoint",
          requiredValue: "maintenance-safety-brief",
          issue: "relationship_missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, requiredCheckpointIds: [] } : task,
          ),
        }),
      },
      {
        expectedViolation: {
          kind: "task",
          taskId: "replace-b17",
          issue: "modified",
          field: "zone_id",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, zoneId: "dock-2" } : task,
          ),
        }),
      },
      {
        expectedViolation: {
          kind: "task_relationship",
          taskId: "replace-b17",
          relationship: "asset",
          requiredValue: "sorter-b17",
          issue: "relationship_missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, assetIds: [] } : task,
          ),
        }),
      },
      {
        expectedViolation: {
          kind: "task_relationship",
          taskId: "replace-b17",
          relationship: "skill",
          requiredValue: "maintenance-electrical",
          issue: "relationship_missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, requiredSkills: [] } : task,
          ),
        }),
      },
      {
        expectedViolation: {
          kind: "task_relationship",
          taskId: "replace-b17",
          relationship: "dependency",
          requiredValue: "lockout-b17",
          issue: "relationship_missing",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, dependsOnTaskIds: [] } : task,
          ),
        }),
      },
    ] as const;

    for (const [index, testCase] of unsafePlans.entries()) {
      const engine = createCedarPointDemoEngine();
      const before = JSON.stringify(engine.exportState());
      const result = engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: `2026-09-15T22:${String(index).padStart(2, "0")}:00-04:00`,
        plan: testCase.plan,
        reason: "Attempt to weaken the server-owned safety baseline.",
      });

      expectFailure(result, "protected_obligation_violation");
      if (!result.ok && result.error.code === "protected_obligation_violation") {
        expect(result.error.violations).toContainEqual(testCase.expectedViolation);
      }
      expect(JSON.stringify(engine.exportState())).toBe(before);
    }
  });

  it("allows scheduling, assignee, and unprotected reroute changes", () => {
    const engine = createCedarPointDemoEngine();
    const readyDraft = createCedarPointReadyDraft(engine.plan.snapshot);
    const safePlan = PlanSnapshotSchema.parse({
      ...readyDraft,
      tasks: readyDraft.tasks.map((task) => {
        if (task.id === "stage-dock-3") {
          return {
            ...task,
            title: "Stage second outbound wave at Dock 5",
            zoneId: "dock-5",
            assigneeIds: ["staff-05"],
          };
        }
        if (task.id === "dispatch-dock-3") {
          return {
            ...task,
            title: "Dispatch rerouted 16 pallets from Dock 5",
            zoneId: "dock-5",
          };
        }
        if (task.id === "lockout-b17") {
          return {
            ...task,
            startAt: "2026-09-15T23:01:00-04:00",
            endAt: "2026-09-15T23:16:00-04:00",
          };
        }
        if (task.id === "replace-b17") {
          return {
            ...task,
            startAt: "2026-09-15T23:16:00-04:00",
            endAt: "2026-09-16T00:36:00-04:00",
          };
        }
        if (task.id === "validate-b17") {
          return {
            ...task,
            startAt: "2026-09-16T00:36:00-04:00",
            endAt: "2026-09-16T00:56:00-04:00",
          };
        }
        return task;
      }),
    });

    const result = engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:10:00-04:00",
      plan: safePlan,
      reason: "Resolve the forklift overlap without changing safety obligations.",
    });

    expect(result.ok).toBe(true);
    expect(engine.plan.revision).toBe(2);
  });

  it("rejects persisted plan history that bypasses protected obligations", async () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:10:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "Create a valid revision before exercising hydration validation.",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: { snapshot: { assumptions: unknown[] } }[];
    };
    const secondPlan = tampered.planHistory[1];
    if (!secondPlan) throw new Error("Expected a second plan revision.");
    secondPlan.snapshot.assumptions = [];

    const hydrated = await ShiftEngine.hydrate(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 1, "snapshot"],
        message: "Plan revision violates server-owned safety obligations.",
      });
    }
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
        rehearsalPolicy: cedarPointRehearsalPolicy,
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
    expect(new Set(engine.assessPlan().conflicts.map((item) => item.code))).toEqual(
      new Set(["duplicate_asset_booking", "unverified_critical_assumption"]),
    );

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

  it("blocks aggregate demand under-allocation", () => {
    const underfilled = PlanSnapshotSchema.parse({
      ...cedarPointInitialPlan,
      tasks: cedarPointInitialPlan.tasks.map((task) =>
        task.id === "dispatch-dock-5" ? { ...task, quantity: 15 } : task,
      ),
    });
    const engine = unwrap(
      ShiftEngine.create({
        world: cedarPointWorld,
        plan: underfilled,
        rehearsalPolicy: cedarPointRehearsalPolicy,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:45:00-04:00",
      }),
    );

    const aggregate = detectConflicts(engine.world, engine.plan).find(
      (item) => item.code === "demand_under_allocated",
    );

    expect(aggregate?.resourceIds).toEqual(["outbound-48"]);
    expect(aggregate?.message).toContain("47 of 48");

    const overfilled = PlanSnapshotSchema.parse({
      ...cedarPointInitialPlan,
      tasks: cedarPointInitialPlan.tasks.map((task) =>
        task.id === "dispatch-dock-5" ? { ...task, quantity: 17 } : task,
      ),
    });
    const overfilledEngine = unwrap(
      ShiftEngine.create({
        world: cedarPointWorld,
        plan: overfilled,
        rehearsalPolicy: cedarPointRehearsalPolicy,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:45:00-04:00",
      }),
    );
    expect(
      detectConflicts(overfilledEngine.world, overfilledEngine.plan).map((item) => item.code),
    ).toContain("demand_over_allocated");

    const taskWithoutQuantity = { ...cedarPointInitialPlan.tasks[5] };
    delete taskWithoutQuantity.quantity;
    expect(
      PlanSnapshotSchema.safeParse({
        ...cedarPointInitialPlan,
        tasks: [taskWithoutQuantity, ...cedarPointInitialPlan.tasks.slice(6)],
      }).success,
    ).toBe(false);
  });
});

describe("rehearsal", () => {
  it("persists deterministic evidence and propagates every task and global blocker", async () => {
    const engine = createCedarPointDemoEngine();
    const command = {
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:46:00-04:00",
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

    const first = unwrap(await engine.rehearse(command));
    const second = unwrap(await engine.rehearse(command));

    expect(first.id).toBe("rehearsal-artifact-1");
    expect(second.id).toBe("rehearsal-artifact-2");
    expect(second.runId).toBe(first.runId);
    expect(second.resultDigest).toBe(first.resultDigest);
    expect(second.trace).toEqual(first.trace);
    expect(first.trace).toHaveLength(cedarPointInitialPlan.tasks.length);
    expect(first.metrics.taskCount).toBe(8);
    expect(first.baselineEligible).toBe(false);
    expect(first.resultDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(first.trace.find((entry) => entry.taskId === "stage-dock-2")?.blockers).toContain(
      "conflict:duplicate_asset_booking",
    );
    expect(first.trace.find((entry) => entry.taskId === "dispatch-dock-2")?.blockers).toContain(
      "blocked_dependency:stage-dock-2",
    );
    expect(first.trace.find((entry) => entry.taskId === "dispatch-dock-5")?.blockers).toContain(
      "blocked_dependency:dispatch-dock-2",
    );
    expect(first.globalBlockers.map((item) => item.code)).toContain(
      "unverified_critical_assumption",
    );
    expect(Object.isFrozen(first.trace)).toBe(true);
    expect(engine.rehearsalHistory).toHaveLength(2);
    expect(engine.activityLedger.slice(-2).map((entry) => entry.type)).toEqual([
      "rehearsal_recorded",
      "rehearsal_recorded",
    ]);
    expect(engine.stateStamp).toEqual({
      ...before,
      ledgerLength: before.ledgerLength + 2,
      rehearsalCount: before.rehearsalCount + 2,
    });
  });
});

describe("human verification and approval", () => {
  it("requires rehearsal evidence before writing an approval request", async () => {
    const engine = createReadyEngine();
    const before = engine.exportState();

    const result = await engine.requestApproval({
      expectedWorldRevision: engine.world.revision,
      expectedPlanRevision: engine.plan.revision,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:57:00-04:00",
      note: "Plan is conflict-free but has not been rehearsed.",
    });

    expectFailure(result, "rehearsal_required");
    if (!result.ok && result.error.code === "rehearsal_required") {
      expect(result.error).toMatchObject({
        worldRevision: 1,
        planRevision: 3,
        reason: "missing",
      });
    }
    expect(engine.exportState()).toEqual(before);
  });

  it("rejects a baseline artifact with a modeled deadline breach", async () => {
    const delayedPolicy = {
      id: "deadline-stress-baseline",
      version: 1,
      scenario: {
        id: "deadline-stress",
        name: "Required deadline stress baseline",
        disruptions: [{ type: "task_delay" as const, taskId: "dispatch-dock-5", delayMinutes: 60 }],
      },
      seed: 7,
    };
    const engine = unwrap(
      ShiftEngine.create({
        world: cedarPointWorld,
        plan: cedarPointInitialPlan,
        rehearsalPolicy: delayedPolicy,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:45:00-04:00",
      }),
    );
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
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T21:55:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: "Dana verified the replacement kit.",
      }),
    );
    const rehearsal = unwrap(
      await engine.rehearse({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:56:00-04:00",
        scenario: delayedPolicy.scenario,
        seed: delayedPolicy.seed,
      }),
    );

    expect(rehearsal.metrics).toMatchObject({
      blockingConflicts: 0,
      blockedTasks: 0,
      deadlineBreaches: 1,
    });
    expect(engine.assessPlan()).toMatchObject({
      status: "rehearsal_required",
      rehearsalFailureReason: "rejected",
    });
    const request = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:57:00-04:00",
    });
    expectFailure(request, "rehearsal_required");
  });

  it("keeps accepted what-if evidence but requires the policy baseline", async () => {
    const engine = createReadyEngine();
    const whatIf = unwrap(
      await engine.rehearse({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:56:00-04:00",
        scenario: {
          id: "easy-what-if",
          name: "Arbitrary easy scenario",
          disruptions: [],
        },
        seed: cedarPointRehearsalPolicy.seed,
      }),
    );
    expect(whatIf.metrics).toMatchObject({
      blockingConflicts: 0,
      blockedTasks: 0,
      deadlineBreaches: 0,
    });
    expect(whatIf.baselineEligible).toBe(false);

    const blocked = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:57:00-04:00",
    });
    expectFailure(blocked, "rehearsal_required");

    const baseline = await recordBaselineRehearsal(engine, "2026-09-15T21:58:00-04:00");
    expect(engine.assessPlan()).toMatchObject({
      status: "ready",
      rehearsal: { id: baseline.id },
    });
    const request = unwrap(
      await engine.requestApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:59:00-04:00",
      }),
    );
    const approval = unwrap(
      await engine.grantApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:00:00-04:00",
        requestId: request.id,
      }),
    );

    expect(baseline.baselineEligible).toBe(true);
    expect(request).toMatchObject({ rehearsalArtifactId: baseline.id, note: "" });
    expect(approval).toMatchObject({ rehearsalArtifactId: baseline.id, note: "" });
  });

  it("trims optional approval notes and rejects notes over the boundary", async () => {
    const engine = createReadyEngine();
    await recordBaselineRehearsal(engine, "2026-09-15T21:56:00-04:00");
    const before = engine.exportState();
    const overlong = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 3,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:57:00-04:00",
      note: "x".repeat(501),
    });
    expectFailure(overlong, "validation_failed");
    expect(engine.exportState()).toEqual(before);

    const request = unwrap(
      await engine.requestApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:57:00-04:00",
        note: "  Review complete.  ",
      }),
    );
    const approval = unwrap(
      await engine.grantApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T21:58:00-04:00",
        requestId: request.id,
        note: "  Approved.  ",
      }),
    );
    expect(request.note).toBe("Review complete.");
    expect(approval.note).toBe("Approved.");
  });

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
    expect(engine.assessPlan().status).toBe("rehearsal_required");
  });

  it("lets agents request approval but only a human approve the exact fingerprint", async () => {
    const engine = createReadyEngine();
    const baseline = await recordBaselineRehearsal(engine, "2026-09-15T21:56:00-04:00");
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
    expect(request.rehearsalArtifactId).toBe(baseline.id);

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

    const staleRehearsal = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:01:00-04:00",
      note: "The prior rehearsal cannot authorize a new plan revision.",
    });
    expectFailure(staleRehearsal, "rehearsal_required");
    const currentBaseline = await recordBaselineRehearsal(engine, "2026-09-15T22:01:30-04:00");
    const currentRequest = unwrap(
      await engine.requestApproval({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:01:45-04:00",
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
      rehearsalArtifactId: currentBaseline.id,
      approvedBy: cedarPointSupervisor,
    });
    expect(engine.assessPlan().status).toBe("approved");
  });
});

describe("assumption evidence provenance", () => {
  it("accepts omitted HTTPS evidence links and rejects unsafe schemes without writes", () => {
    const withoutUri = createCedarPointDemoEngine();
    const attached = unwrap(
      withoutUri.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:51:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: "physical-inventory-note",
          summary: "Physical inventory note supplied without a remote link.",
        },
      }),
    );
    expect(attached.snapshot.assumptions[0]?.evidence[0]).not.toHaveProperty("sourceUri");

    for (const [index, sourceUri] of [
      "http://example.invalid/evidence",
      "javascript:alert(1)",
      "data:text/plain,unsafe",
    ].entries()) {
      const engine = createCedarPointDemoEngine();
      const before = engine.exportState();
      const rejected = engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:51:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: `unsafe-source-${index}`,
          summary: "This source scheme is outside the evidence boundary.",
          sourceUri,
        },
      });
      expectFailure(rejected, "validation_failed");
      expect(engine.exportState()).toEqual(before);
    }
  });

  it("reopens a verified assumption and invalidates approval until human re-verification", async () => {
    const engine = await createApprovedEngine();
    const priorApproval = engine.approvals[0];

    const reopened = unwrap(
      engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:05:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: "late-cycle-count",
          summary: "A later cycle count requires the kit identity to be checked again.",
          sourceUri: "https://example.invalid/evidence/late-cycle-count",
        },
      }),
    );
    const assumption = reopened.snapshot.assumptions[0];
    expect(assumption).toMatchObject({ status: "unverified" });
    expect(assumption).not.toHaveProperty("verification");
    expect(assumption?.evidence.at(-1)?.id).toBe("late-cycle-count");
    expect(engine.approvals[0]).toEqual(priorApproval);
    expect(engine.assessPlan().status).toBe("blocked");

    const blockedRequest = await engine.requestApproval({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:06:00-04:00",
    });
    expectFailure(blockedRequest, "plan_not_ready");

    const reverified = unwrap(
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:07:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: "Dana reconciled the cycle count against the physical kit label.",
      }),
    );
    expect(reverified.revision).toBe(5);
    expect(engine.assessPlan()).toMatchObject({
      status: "rehearsal_required",
      rehearsalFailureReason: "missing",
    });
  });

  it("rejects unsafe evidence links during state hydration", async () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:51:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: "safe-source",
          summary: "Safe evidence before persistence tampering.",
          sourceUri: "https://example.invalid/evidence/safe-source",
        },
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: {
        snapshot: {
          assumptions: { evidence: { sourceUri?: string }[] }[];
        };
      }[];
    };
    const evidence = tampered.planHistory[1]?.snapshot.assumptions[0]?.evidence[0];
    if (!evidence) throw new Error("Expected persisted assumption evidence.");
    evidence.sourceUri = "data:text/plain,unsafe";

    expectFailure(await ShiftEngine.hydrate(tampered), "validation_failed");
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
    expect(first.approval).toContain("cedar-point-baseline-policy v1");
    expect(first.approval).toContain("rehearsal-artifact-1");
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
    expect(engine.assessPlan().status).toBe("rehearsal_required");

    const staleRehearsal = await engine.requestApproval({
      expectedWorldRevision: 2,
      expectedPlanRevision: reconciled.revision,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:49:00-04:00",
    });
    expectFailure(staleRehearsal, "rehearsal_required");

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

  it("rejects tampered reversible revision metadata during hydration", async () => {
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
    type MutableReversibleState = {
      activityLedger: {
        planRevision?: number;
        reversibleChange?: { fromRevision: number; toRevision: number };
      }[];
    };

    const badFrom = JSON.parse(JSON.stringify(engine.exportState())) as MutableReversibleState;
    const badFromChange = badFrom.activityLedger[1]?.reversibleChange;
    if (!badFromChange) throw new Error("Expected reversible activity metadata.");
    badFromChange.fromRevision = 2;
    expectFailure(await ShiftEngine.hydrate(badFrom), "validation_failed");

    const badTo = JSON.parse(JSON.stringify(engine.exportState())) as MutableReversibleState;
    const badToActivity = badTo.activityLedger[1];
    if (!badToActivity?.reversibleChange) {
      throw new Error("Expected reversible activity metadata.");
    }
    badToActivity.reversibleChange.toRevision = 1;
    badToActivity.planRevision = 1;
    expectFailure(await ShiftEngine.hydrate(badTo), "validation_failed");
  });

  it("rejects duplicate compensation targets during hydration", async () => {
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
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T21:53:00-04:00",
        targetChangeId: "activity-2",
      }),
    );
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:54:00-04:00",
        plan: engine.plan.snapshot,
        reason: "Append a later plan revision.",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      activityLedger: { compensatesActivityId?: string }[];
    };
    const laterActivity = tampered.activityLedger[3];
    if (!laterActivity) throw new Error("Expected a later plan activity.");
    laterActivity.compensatesActivityId = "activity-2";

    expectFailure(await ShiftEngine.hydrate(tampered), "validation_failed");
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
    expect(hydrated.exportState().version).toBe(2);
    expect(hydrated.rehearsalPolicy).toEqual(cedarPointRehearsalPolicy);
    expect(hydrated.rehearsalHistory).toHaveLength(1);
    expect(hydrated.rehearsalHistory[0]).toMatchObject({
      id: "rehearsal-artifact-1",
      baselineEligible: true,
      rehearsalPolicyId: cedarPointRehearsalPolicy.id,
      rehearsalPolicyVersion: cedarPointRehearsalPolicy.version,
    });
    expect(hydrated.approvalRequests).toHaveLength(1);
    expect(hydrated.approvals).toHaveLength(1);
    expect(Object.isFrozen(hydrated.world.snapshot)).toBe(true);
    expect(Object.isFrozen(hydrated.rehearsalHistory[0]?.trace)).toBe(true);

    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      approvalRequests: { planDigest: string }[];
    };
    const persistedRequest = tampered.approvalRequests[0];
    if (!persistedRequest) throw new Error("Expected a persisted approval request.");
    persistedRequest.planDigest = "0".repeat(64);
    expectFailure(await ShiftEngine.hydrate(tampered), "validation_failed");

    const tamperedRehearsal = JSON.parse(JSON.stringify(engine.exportState())) as {
      rehearsalHistory: { metrics: { lateMinutes: number } }[];
    };
    const persistedRehearsal = tamperedRehearsal.rehearsalHistory[0];
    if (!persistedRehearsal) throw new Error("Expected a persisted rehearsal artifact.");
    persistedRehearsal.metrics.lateMinutes += 1;
    expectFailure(await ShiftEngine.hydrate(tamperedRehearsal), "validation_failed");

    const beforeLedgerLength = hydrated.activityLedger.length;
    const latest = hydrated.getLatestReversiblePlanChange();
    expect(latest?.activityId).toBe("activity-8");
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
        targetChangeId: "activity-8",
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
