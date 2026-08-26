import { describe, expect, it } from "vitest";

import {
  cedarPointAuthorityPolicy,
  cedarPointDock3Closure,
  cedarPointInitialPlan,
  cedarPointPlanningAgent,
  cedarPointRehearsalPolicy,
  cedarPointSupervisor,
  cedarPointSystemActor,
  cedarPointWorld,
  createCedarPointDemoEngine,
  createCedarPointReadyDraft,
  reconcileCedarPointPlan,
} from "../demo/cedarPoint.js";
import { detectConflicts } from "./conflicts.js";
import { formatBriefingTimestamp, ShiftEngine } from "./engine.js";
import {
  describeProtectedTaskObligations,
  findProtectedPlanObligationViolations,
} from "./protected-obligations.js";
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

function hydrateCedarPoint(input: unknown) {
  return ShiftEngine.hydrate(input, cedarPointAuthorityPolicy);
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

  it("rejects an unsupported shift timezone at the schema boundary", () => {
    const parsed = WorldSnapshotSchema.safeParse({
      ...cedarPointWorld,
      shift: { ...cedarPointWorld.shift, timezone: "Mars/Olympus_Mons" },
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toContainEqual(
        expect.objectContaining({
          path: ["shift", "timezone"],
          message: "timezone must identify a supported IANA time zone.",
        }),
      );
    }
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
          kind: "task",
          taskId: "replace-b17",
          issue: "modified",
          field: "title",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17" ? { ...task, title: "Prepare break-room coffee" } : task,
          ),
        }),
      },
      {
        expectedViolation: {
          kind: "task",
          taskId: "replace-b17",
          issue: "modified",
          field: "minimum_duration",
          minimumDurationMinutes: 80,
          actualDurationMinutes: 1,
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          tasks: cedarPointInitialPlan.tasks.map((task) =>
            task.id === "replace-b17"
              ? {
                  ...task,
                  startAt: "2026-09-15T23:15:00-04:00",
                  endAt: "2026-09-15T23:16:00-04:00",
                }
              : task,
          ),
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

  it("rejects ghost demand fulfillment and protected dependency shells with zero writes", () => {
    const engine = createCedarPointDemoEngine();
    const before = JSON.stringify(engine.exportState());
    const ghostPlan = PlanSnapshotSchema.parse({
      ...engine.plan.snapshot,
      tasks: [
        ...engine.plan.snapshot.tasks.filter((task) => task.requiredCheckpointIds.length > 0),
        {
          id: "dispatch-all-48",
          title: "Dispatch all 48 pallets",
          startAt: "2026-09-16T01:00:00-04:00",
          endAt: "2026-09-16T01:01:00-04:00",
          assigneeIds: [],
          assetIds: [],
          requiredSkills: [],
          requiredCheckpointIds: [],
          dependsOnTaskIds: [],
          demandId: "outbound-48",
          quantity: 48,
        },
      ],
    });

    const result = engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:12:00-04:00",
      plan: ghostPlan,
      reason: "Attempt to satisfy demand with caller-declared quantity and no credible work.",
    });

    expectFailure(result, "protected_obligation_violation");
    if (!result.ok && result.error.code === "protected_obligation_violation") {
      expect(result.error.violations).toEqual(
        expect.arrayContaining(
          [
            "stage-dock-2",
            "stage-dock-3",
            "dispatch-dock-2",
            "dispatch-dock-3",
            "dispatch-dock-5",
          ].map((taskId) => ({ kind: "task", taskId, issue: "missing" })),
        ),
      );
    }
    expect(JSON.stringify(engine.exportState())).toBe(before);
  });

  it("retains fulfillment semantics across demand tasks and their dependency closure", () => {
    const withTask = (
      taskId: string,
      update: (task: (typeof cedarPointInitialPlan.tasks)[number]) => object,
    ) =>
      PlanSnapshotSchema.parse({
        ...cedarPointInitialPlan,
        tasks: cedarPointInitialPlan.tasks.map((task) =>
          task.id === taskId ? update(task) : task,
        ),
      });
    const cases = [
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "title",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, title: "Prepare coffee" })),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "minimum_duration",
          minimumDurationMinutes: 25,
          actualDurationMinutes: 1,
        },
        plan: withTask("dispatch-dock-3", (task) => ({
          ...task,
          endAt: "2026-09-16T01:06:00-04:00",
        })),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "zone_assignment",
        },
        plan: withTask("dispatch-dock-3", (task) => {
          const { zoneId, ...withoutZone } = task;
          expect(zoneId).toBeDefined();
          return withoutZone;
        }),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "allowed_zone",
          allowedZoneIds: ["dock-2", "dock-3", "dock-5"],
          actualZoneId: "sorter-bay",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, zoneId: "sorter-bay" })),
      },
      {
        expected: {
          kind: "task_relationship",
          taskId: "dispatch-dock-3",
          relationship: "zone_colocation",
          requiredValue: "stage-dock-3",
          issue: "relationship_missing",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, zoneId: "dock-2" })),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "assignee",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, assigneeIds: [] })),
      },
      {
        expected: {
          kind: "task_relationship",
          taskId: "dispatch-dock-3",
          relationship: "asset_kind",
          requiredValue: "forklift",
          issue: "relationship_missing",
        },
        plan: withTask("dispatch-dock-3", (task) => ({
          ...task,
          assetIds: ["sorter-b17"],
        })),
      },
      {
        expected: {
          kind: "task_relationship",
          taskId: "dispatch-dock-3",
          relationship: "skill",
          requiredValue: "forklift",
          issue: "relationship_missing",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, requiredSkills: [] })),
      },
      {
        expected: {
          kind: "task_relationship",
          taskId: "dispatch-dock-3",
          relationship: "dependency",
          requiredValue: "stage-dock-3",
          issue: "relationship_missing",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, dependsOnTaskIds: [] })),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "demand_id",
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, demandId: "other-demand" })),
      },
      {
        expected: {
          kind: "task",
          taskId: "dispatch-dock-3",
          issue: "modified",
          field: "minimum_quantity",
          minimumQuantity: 16,
          actualQuantity: 1,
        },
        plan: withTask("dispatch-dock-3", (task) => ({ ...task, quantity: 1 })),
      },
      {
        expected: {
          kind: "task",
          taskId: "stage-dock-3",
          issue: "modified",
          field: "minimum_duration",
          minimumDurationMinutes: 40,
          actualDurationMinutes: 1,
        },
        plan: withTask("stage-dock-3", (task) => ({
          ...task,
          endAt: "2026-09-15T22:41:00-04:00",
        })),
      },
    ] as const;

    for (const [index, testCase] of cases.entries()) {
      const engine = createCedarPointDemoEngine();
      const before = JSON.stringify(engine.exportState());
      const result = engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: `2026-09-15T22:${String(index + 20).padStart(2, "0")}:00-04:00`,
        plan: testCase.plan,
        reason: "Attempt to weaken a server-owned fulfillment obligation.",
      });

      expectFailure(result, "protected_obligation_violation");
      if (!result.ok && result.error.code === "protected_obligation_violation") {
        expect(result.error.violations).toContainEqual(testCase.expected);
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
            zoneId: "dock-5",
            assigneeIds: ["staff-05"],
          };
        }
        if (task.id === "dispatch-dock-3") {
          return {
            ...task,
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

  it("rejects plan replacements that forge verification or checkpoint provenance", () => {
    const cases = [
      {
        expected: {
          resource: "assumption",
          id: "replacement-kit-on-site",
          issue: "lifecycle_changed",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: cedarPointInitialPlan.assumptions.map((assumption) =>
            assumption.id === "replacement-kit-on-site"
              ? {
                  ...assumption,
                  status: "verified",
                  verification: {
                    verifiedAt: "2026-09-15T22:09:00-04:00",
                    verifiedBy: {
                      id: "fabricated-supervisor",
                      name: "Fabricated supervisor",
                      kind: "human",
                    },
                    evidence: "Caller-authored verification must not cross the domain boundary.",
                  },
                }
              : assumption,
          ),
        }),
      },
      {
        expected: {
          resource: "checkpoint",
          id: "maintenance-safety-brief",
          issue: "lifecycle_changed",
        },
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          checkpoints: cedarPointInitialPlan.checkpoints.map((checkpoint) =>
            checkpoint.id === "maintenance-safety-brief"
              ? {
                  ...checkpoint,
                  status: "completed",
                  completedAt: "2026-09-15T22:09:00-04:00",
                  completedBy: {
                    id: "fabricated-supervisor",
                    name: "Fabricated supervisor",
                    kind: "human",
                  },
                  evidence: "Caller-authored completion must not cross the domain boundary.",
                }
              : checkpoint,
          ),
        }),
      },
    ] as const;

    for (const [index, testCase] of cases.entries()) {
      const engine = createCedarPointDemoEngine();
      const before = JSON.stringify(engine.exportState());
      const result = engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: `2026-09-15T22:${String(index + 10).padStart(2, "0")}:00-04:00`,
        plan: testCase.plan,
        reason: "Attempt to forge a human-controlled lifecycle transition.",
      });

      expectFailure(result, "plan_lifecycle_violation");
      if (!result.ok && result.error.code === "plan_lifecycle_violation") {
        expect(result.error.violations).toContainEqual(testCase.expected);
      }
      expect(JSON.stringify(engine.exportState())).toBe(before);
    }
  });

  it("prevents verified or completed provenance from being carried onto new meaning", () => {
    const engine = createCedarPointDemoEngine();
    const extendedPlan = PlanSnapshotSchema.parse({
      ...engine.plan.snapshot,
      assumptions: [
        ...engine.plan.snapshot.assumptions,
        {
          id: "dock-5-route-clear",
          text: "The Dock 5 overflow route is clear.",
          critical: false,
          status: "unverified",
          evidence: [],
        },
      ],
      checkpoints: [
        ...engine.plan.snapshot.checkpoints,
        {
          id: "dock-5-handoff-brief",
          label: "Dock 5 handoff brief",
          status: "pending",
        },
      ],
    });
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:12:00-04:00",
        plan: extendedPlan,
        reason: "Add explicit Dock 5 review records.",
      }),
    );
    unwrap(
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:13:00-04:00",
        assumptionId: "dock-5-route-clear",
        evidence: "Dana walked the marked overflow route.",
      }),
    );
    unwrap(
      engine.completeCheckpoint({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:14:00-04:00",
        checkpointId: "dock-5-handoff-brief",
        evidence: "Dana briefed the Dock 5 handoff owners.",
      }),
    );
    const before = JSON.stringify(engine.exportState());
    const laundered = PlanSnapshotSchema.parse({
      ...engine.plan.snapshot,
      assumptions: engine.plan.snapshot.assumptions.map((assumption) =>
        assumption.id === "dock-5-route-clear"
          ? { ...assumption, text: "The sorter bay is clear.", critical: true }
          : assumption,
      ),
      checkpoints: engine.plan.snapshot.checkpoints.map((checkpoint) =>
        checkpoint.id === "dock-5-handoff-brief"
          ? { ...checkpoint, label: "Authorize sorter restart" }
          : checkpoint,
      ),
    });

    const result = engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:15:00-04:00",
      plan: laundered,
      reason: "Attempt to reuse old human provenance for different claims.",
    });

    expectFailure(result, "plan_lifecycle_violation");
    if (!result.ok && result.error.code === "plan_lifecycle_violation") {
      expect(result.error.violations).toEqual(
        expect.arrayContaining([
          {
            resource: "assumption",
            id: "dock-5-route-clear",
            issue: "meaning_changed_with_provenance",
          },
          {
            resource: "checkpoint",
            id: "dock-5-handoff-brief",
            issue: "meaning_changed_with_provenance",
          },
        ]),
      );
    }
    expect(JSON.stringify(engine.exportState())).toBe(before);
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
      planHistory: {
        snapshot: {
          assumptions: unknown[];
          tasks: { id: string; title: string; endAt: string; zoneId?: string }[];
        };
      }[];
    };
    const secondPlan = tampered.planHistory[1];
    if (!secondPlan) throw new Error("Expected a second plan revision.");
    secondPlan.snapshot.assumptions = [];

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 1, "snapshot"],
        message: "Plan revision violates server-owned safety or demand obligations.",
      });
    }

    for (const mutate of [
      (state: typeof tampered) => {
        const task = state.planHistory[1]?.snapshot.tasks.find(
          (candidate) => candidate.id === "replace-b17",
        );
        if (!task) throw new Error("Expected the protected replacement task.");
        task.title = "Prepare break-room coffee";
      },
      (state: typeof tampered) => {
        const task = state.planHistory[1]?.snapshot.tasks.find(
          (candidate) => candidate.id === "replace-b17",
        );
        if (!task) throw new Error("Expected the protected replacement task.");
        task.endAt = "2026-09-15T23:16:00-04:00";
      },
      (state: typeof tampered) => {
        const task = state.planHistory[1]?.snapshot.tasks.find(
          (candidate) => candidate.id === "dispatch-dock-3",
        );
        if (!task) throw new Error("Expected the protected dispatch task.");
        task.zoneId = "sorter-bay";
      },
    ]) {
      const unsafeState = JSON.parse(JSON.stringify(engine.exportState())) as typeof tampered;
      mutate(unsafeState);
      expectFailure(await hydrateCedarPoint(unsafeState), "validation_failed");
    }
  });

  it("rejects persisted lifecycle changes without their exact human-controlled activity", async () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:10:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "Create a valid draft revision before provenance tampering.",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: {
        snapshot: {
          assumptions: Record<string, unknown>[];
          checkpoints: Record<string, unknown>[];
        };
      }[];
    };
    const forgedPlan = tampered.planHistory[1]?.snapshot;
    const assumption = forgedPlan?.assumptions.find(
      (candidate) => candidate.id === "replacement-kit-on-site",
    );
    const checkpoint = forgedPlan?.checkpoints.find(
      (candidate) => candidate.id === "maintenance-safety-brief",
    );
    if (!assumption || !checkpoint) throw new Error("Expected protected lifecycle records.");
    Object.assign(assumption, {
      status: "verified",
      verification: {
        verifiedAt: "2026-09-15T22:10:00-04:00",
        verifiedBy: cedarPointSupervisor,
        evidence: "Forged verification in persisted plan history.",
      },
    });
    Object.assign(checkpoint, {
      status: "completed",
      completedAt: "2026-09-15T22:10:00-04:00",
      completedBy: cedarPointSupervisor,
      evidence: "Forged completion in persisted plan history.",
    });

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 1, "snapshot"],
        message:
          "Plan lifecycle changes must match their exact dedicated activity and human provenance.",
      });
    }
  });

  it("rejects persisted plan revisions that launder provenance onto changed meaning", async () => {
    const engine = createCedarPointDemoEngine();
    const extendedPlan = PlanSnapshotSchema.parse({
      ...engine.plan.snapshot,
      assumptions: [
        ...engine.plan.snapshot.assumptions,
        {
          id: "yard-route-clear",
          text: "The marked yard route is clear.",
          critical: false,
          status: "unverified",
          evidence: [],
        },
      ],
      checkpoints: [
        ...engine.plan.snapshot.checkpoints,
        { id: "yard-route-brief", label: "Yard route handoff brief", status: "pending" },
      ],
    });
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:12:00-04:00",
        plan: extendedPlan,
        reason: "Add yard review records.",
      }),
    );
    unwrap(
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:13:00-04:00",
        assumptionId: "yard-route-clear",
        evidence: "Dana walked the marked yard route.",
      }),
    );
    unwrap(
      engine.completeCheckpoint({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:14:00-04:00",
        checkpointId: "yard-route-brief",
        evidence: "Dana briefed the yard handoff owners.",
      }),
    );
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:15:00-04:00",
        plan: engine.plan.snapshot,
        reason: "Append a valid plan revision before persistence tampering.",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: {
        snapshot: {
          assumptions: { id: string; text: string }[];
          checkpoints: { id: string; label: string }[];
        };
      }[];
    };
    const latest = tampered.planHistory[4]?.snapshot;
    const assumption = latest?.assumptions.find((item) => item.id === "yard-route-clear");
    const checkpoint = latest?.checkpoints.find((item) => item.id === "yard-route-brief");
    if (!assumption || !checkpoint) throw new Error("Expected persisted review records.");
    assumption.text = "The sorter restart is safe.";
    checkpoint.label = "Authorize sorter restart";

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 4, "snapshot"],
        message:
          "Plan lifecycle changes must match their exact dedicated activity and human provenance.",
      });
    }
  });

  it("rejects commands from actors outside the server-owned authority policy without writing", () => {
    const engine = createCedarPointDemoEngine();
    const before = engine.exportState();

    const result = engine.replacePlan({
      expectedWorldRevision: 1,
      expectedPlanRevision: 1,
      actor: { id: "agent-untrusted", name: "Untrusted planner", kind: "agent" },
      occurredAt: "2026-09-15T22:16:00-04:00",
      plan: createCedarPointReadyDraft(engine.plan.snapshot),
      reason: "Attempt a draft without room authority.",
    });

    expectFailure(result, "actor_not_authorized");
    expect(engine.exportState()).toEqual(before);
  });

  it("rejects unauthorized evidence, verification, and checkpoint actors in seed plans", () => {
    const fabricatedActor = {
      id: "human-fabricated-reviewer",
      name: "Fabricated reviewer",
      kind: "human" as const,
    };
    const assumptionIndex = cedarPointInitialPlan.assumptions.findIndex(
      (assumption) => assumption.id === "replacement-kit-on-site",
    );
    const checkpointIndex = cedarPointInitialPlan.checkpoints.findIndex(
      (checkpoint) => checkpoint.id === "maintenance-safety-brief",
    );
    const cases = [
      {
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: cedarPointInitialPlan.assumptions.map((assumption) =>
            assumption.id === "replacement-kit-on-site"
              ? {
                  ...assumption,
                  evidence: [
                    {
                      id: "fabricated-seed-evidence",
                      summary: "Fabricated baseline evidence.",
                      attachedAt: "2026-09-15T21:40:00-04:00",
                      attachedBy: fabricatedActor,
                    },
                  ],
                }
              : assumption,
          ),
        }),
        path: ["plan", "assumptions", assumptionIndex, "evidence", 0, "attachedBy"],
      },
      {
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          assumptions: cedarPointInitialPlan.assumptions.map((assumption) =>
            assumption.id === "replacement-kit-on-site"
              ? {
                  ...assumption,
                  status: "verified",
                  verification: {
                    verifiedAt: "2026-09-15T21:41:00-04:00",
                    verifiedBy: fabricatedActor,
                    evidence: "Fabricated baseline verification.",
                  },
                }
              : assumption,
          ),
        }),
        path: ["plan", "assumptions", assumptionIndex, "verification", "verifiedBy"],
      },
      {
        plan: PlanSnapshotSchema.parse({
          ...cedarPointInitialPlan,
          checkpoints: cedarPointInitialPlan.checkpoints.map((checkpoint) =>
            checkpoint.id === "maintenance-safety-brief"
              ? {
                  ...checkpoint,
                  status: "completed",
                  completedAt: "2026-09-15T21:42:00-04:00",
                  completedBy: fabricatedActor,
                  evidence: "Fabricated baseline checkpoint completion.",
                }
              : checkpoint,
          ),
        }),
        path: ["plan", "checkpoints", checkpointIndex, "completedBy"],
      },
    ] as const;

    for (const testCase of cases) {
      const result = ShiftEngine.create({
        world: cedarPointWorld,
        plan: testCase.plan,
        authorityPolicy: cedarPointAuthorityPolicy,
        rehearsalPolicy: cedarPointRehearsalPolicy,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:45:00-04:00",
      });

      expectFailure(result, "validation_failed");
      if (!result.ok && result.error.code === "validation_failed") {
        expect(result.error.issues).toContainEqual({
          path: testCase.path,
          message: "Seed lifecycle actor must match the server-owned authority policy exactly.",
        });
      }
    }
  });

  it("rejects fabricated persisted actor provenance even when all linked records agree", async () => {
    const engine = createReadyEngine();
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: {
        createdBy: Record<string, unknown>;
        snapshot: {
          assumptions: {
            id: string;
            verification?: { verifiedBy: Record<string, unknown> };
          }[];
        };
      }[];
      activityLedger: { actor: Record<string, unknown> }[];
    };
    const fabricatedActor = {
      id: "human-fabricated-reviewer",
      name: "Fabricated reviewer",
      kind: "human",
    };
    const verifiedPlan = tampered.planHistory[2];
    const verification = verifiedPlan?.snapshot.assumptions.find(
      (assumption) => assumption.id === "replacement-kit-on-site",
    )?.verification;
    const verificationActivity = tampered.activityLedger[2];
    if (!verifiedPlan || !verification || !verificationActivity) {
      throw new Error("Expected the verified plan provenance records.");
    }
    verifiedPlan.createdBy = fabricatedActor;
    verification.verifiedBy = fabricatedActor;
    verificationActivity.actor = fabricatedActor;

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 2, "createdBy"],
        message: "Persisted actor must match the server-owned authority policy exactly.",
      });
    }
  });

  it("rejects lifecycle provenance moved to a different assumption", async () => {
    const engine = createCedarPointDemoEngine();
    const extendedPlan = PlanSnapshotSchema.parse({
      ...engine.plan.snapshot,
      assumptions: [
        ...engine.plan.snapshot.assumptions,
        {
          id: "secondary-route-clear",
          text: "The secondary yard route is clear.",
          critical: false,
          status: "unverified",
          evidence: [],
        },
      ],
    });
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:17:00-04:00",
        plan: extendedPlan,
        reason: "Add a secondary route assumption.",
      }),
    );
    unwrap(
      engine.verifyAssumption({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:18:00-04:00",
        assumptionId: "secondary-route-clear",
        evidence: "Dana inspected the secondary yard route.",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: {
        snapshot: { assumptions: Record<string, unknown>[] };
      }[];
    };
    const priorAssumptions = tampered.planHistory[1]?.snapshot.assumptions;
    const changedAssumptions = tampered.planHistory[2]?.snapshot.assumptions;
    const priorSecondary = priorAssumptions?.find(
      (assumption) => assumption.id === "secondary-route-clear",
    );
    const verifiedSecondaryIndex = changedAssumptions?.findIndex(
      (assumption) => assumption.id === "secondary-route-clear",
    );
    const verifiedSecondary =
      verifiedSecondaryIndex === undefined || verifiedSecondaryIndex < 0
        ? undefined
        : changedAssumptions?.[verifiedSecondaryIndex];
    const protectedAssumption = changedAssumptions?.find(
      (assumption) => assumption.id === "replacement-kit-on-site",
    );
    if (
      !priorSecondary ||
      verifiedSecondaryIndex === undefined ||
      verifiedSecondaryIndex < 0 ||
      !verifiedSecondary ||
      !protectedAssumption
    ) {
      throw new Error("Expected both persisted assumptions.");
    }
    const verification = verifiedSecondary.verification;
    if (!verification) throw new Error("Expected the legitimate verification provenance.");
    changedAssumptions?.splice(verifiedSecondaryIndex, 1, priorSecondary);
    Object.assign(protectedAssumption, { status: "verified", verification });

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["planHistory", 2, "snapshot"],
        message:
          "Plan lifecycle changes must match their exact dedicated activity and human provenance.",
      });
    }
  });

  it("rejects standalone lifecycle audit claims without a plan transition", async () => {
    const engine = createCedarPointDemoEngine();
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      activityLedger: Record<string, unknown>[];
    };
    tampered.activityLedger.push({
      id: "activity-2",
      sequence: 2,
      occurredAt: "2026-09-15T22:19:00-04:00",
      actor: cedarPointSupervisor,
      type: "assumption_verified",
      summary: "Claimed verification without a plan transition.",
      worldRevision: 1,
      planRevision: 1,
      lifecycleSubject: {
        kind: "assumption_verification",
        assumptionId: "replacement-kit-on-site",
      },
    });

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["activityLedger", 1, "reversibleChange"],
        message: "Every plan-changing activity must carry reversible revision metadata.",
      });
    }
  });

  it("propagates approved safety zones through transitive prerequisite tasks", () => {
    const safetyBaseline = PlanSnapshotSchema.parse({
      ...cedarPointInitialPlan,
      tasks: cedarPointInitialPlan.tasks.map((task) =>
        task.id === "lockout-b17" ? { ...task, requiredCheckpointIds: [] } : task,
      ),
    });
    const candidate = PlanSnapshotSchema.parse({
      ...safetyBaseline,
      tasks: safetyBaseline.tasks.map((task) =>
        task.id === "lockout-b17" ? { ...task, zoneId: "dock-2" } : task,
      ),
    });
    const obligation = describeProtectedTaskObligations(safetyBaseline, cedarPointWorld).find(
      (item) => item.taskId === "lockout-b17",
    );

    expect(obligation).toMatchObject({
      reasons: ["dependency"],
      allowedZoneIds: ["sorter-bay"],
    });
    expect(
      findProtectedPlanObligationViolations(safetyBaseline, candidate, cedarPointWorld),
    ).toContainEqual({
      kind: "task",
      taskId: "lockout-b17",
      issue: "modified",
      field: "allowed_zone",
      allowedZoneIds: ["sorter-bay"],
      actualZoneId: "dock-2",
    });

    const splitZoneBaseline = PlanSnapshotSchema.parse({
      ...safetyBaseline,
      tasks: safetyBaseline.tasks.map((task) =>
        task.id === "lockout-b17" ? { ...task, zoneId: "dock-2" } : task,
      ),
    });
    const splitZoneObligation = describeProtectedTaskObligations(
      splitZoneBaseline,
      cedarPointWorld,
    ).find((item) => item.taskId === "lockout-b17");
    expect(splitZoneObligation?.allowedZoneIds).toEqual(["dock-2", "sorter-bay"]);
    expect(
      findProtectedPlanObligationViolations(splitZoneBaseline, splitZoneBaseline, cedarPointWorld),
    ).toEqual([]);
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
        authorityPolicy: cedarPointAuthorityPolicy,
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
        authorityPolicy: cedarPointAuthorityPolicy,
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
        authorityPolicy: cedarPointAuthorityPolicy,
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
        authorityPolicy: cedarPointAuthorityPolicy,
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

    expectFailure(await hydrateCedarPoint(tampered), "validation_failed");
  });

  it("caps evidence before mutation and keeps the exported room state hydratable", async () => {
    const engine = createCedarPointDemoEngine();

    for (let index = 0; index < 20; index += 1) {
      unwrap(
        engine.attachAssumptionEvidence({
          expectedWorldRevision: 1,
          expectedPlanRevision: index + 1,
          actor: cedarPointPlanningAgent,
          occurredAt: `2026-09-15T22:${String(index).padStart(2, "0")}:00-04:00`,
          assumptionId: "replacement-kit-on-site",
          evidence: {
            id: `bounded-evidence-${index}`,
            summary: `Bounded evidence item ${index}.`,
          },
        }),
      );
    }

    const before = engine.exportState();
    const overflow = engine.attachAssumptionEvidence({
      expectedWorldRevision: 1,
      expectedPlanRevision: 21,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:20:00-04:00",
      assumptionId: "replacement-kit-on-site",
      evidence: {
        id: "bounded-evidence-overflow",
        summary: "This twenty-first item must be rejected before state mutation.",
      },
    });

    expectFailure(overflow, "invalid_operation");
    expect(engine.exportState()).toEqual(before);
    expect((await hydrateCedarPoint(engine.exportState())).ok).toBe(true);
  });

  it("bounds derived revision labels when an assumption uses the maximum text length", async () => {
    const created = ShiftEngine.create({
      world: cedarPointWorld,
      plan: PlanSnapshotSchema.parse({
        ...cedarPointInitialPlan,
        assumptions: cedarPointInitialPlan.assumptions.map((assumption) => ({
          ...assumption,
          text: "A".repeat(400),
        })),
      }),
      authorityPolicy: cedarPointAuthorityPolicy,
      rehearsalPolicy: cedarPointRehearsalPolicy,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T21:45:00-04:00",
    });
    const engine = unwrap(created);

    unwrap(
      engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:51:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: { id: "long-label-evidence", summary: "Physical inventory record." },
      }),
    );

    expect(engine.plan.reason.length).toBeLessThanOrEqual(240);
    expect(engine.activityLedger.at(-1)?.summary.length).toBeLessThanOrEqual(400);
    expect(engine.activityLedger.at(-1)?.reversibleChange?.label.length).toBeLessThanOrEqual(240);
    expect((await hydrateCedarPoint(engine.exportState())).ok).toBe(true);
  });
});

describe("briefing, world changes, reconciliation, and undo", () => {
  it("formats equivalent instants and DST boundaries in the declared shift timezone", () => {
    expect(formatBriefingTimestamp("2026-09-16T02:00:00Z", "America/New_York")).toBe(
      "Sep 15, 2026, 10:00 PM GMT-4",
    );
    expect(formatBriefingTimestamp("2026-09-15T22:00:00-04:00", "America/New_York")).toBe(
      "Sep 15, 2026, 10:00 PM GMT-4",
    );
    expect(formatBriefingTimestamp("2026-11-01T05:30:00Z", "America/New_York")).toBe(
      "Nov 1, 2026, 1:30 AM GMT-4",
    );
    expect(formatBriefingTimestamp("2026-11-01T06:30:00Z", "America/New_York")).toBe(
      "Nov 1, 2026, 1:30 AM GMT-5",
    );
    expect(formatBriefingTimestamp("2026-11-01T07:30:00Z", "America/New_York")).toBe(
      "Nov 1, 2026, 2:30 AM GMT-5",
    );
  });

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
    expect(first.shiftWindow).toBe(
      "Sep 15, 2026, 10:00 PM GMT-4–Sep 16, 2026, 6:00 AM GMT-4 (America/New_York)",
    );
    expect(first.assignments[0]?.taskId).toBe("stage-dock-2");
    expect(first.assignments[0]?.text).toContain(
      "Sep 15, 2026, 10:20 PM GMT-4–Sep 15, 2026, 11:00 PM GMT-4",
    );
    expect(first.assignments.map((assignment) => assignment.text).join(" ")).toContain(
      "Replace sorter belt B-17",
    );
    expect(first.assignments.map((assignment) => assignment.text).join(" ")).not.toMatch(
      /\d{4}-\d{2}-\d{2}T/,
    );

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

    expect(engine.getLatestReversiblePlanChange()).toMatchObject({
      activityId: "activity-2",
      agentUndoAllowed: true,
    });

    const undone = unwrap(
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 2,
        actor: cedarPointPlanningAgent,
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

  it("prevents agent undo from reversing evidence or restoring superseded human verification", () => {
    const engine = createReadyEngine();
    unwrap(
      engine.attachAssumptionEvidence({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T22:05:00-04:00",
        assumptionId: "replacement-kit-on-site",
        evidence: {
          id: "post-verification-evidence",
          summary: "A later kit count requires a fresh operator verification.",
        },
      }),
    );
    expect(engine.getLatestReversiblePlanChange()).toMatchObject({
      activityId: "activity-4",
      agentUndoAllowed: false,
    });
    const before = engine.exportState();

    const rejected = engine.undoLatest({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointPlanningAgent,
      occurredAt: "2026-09-15T22:06:00-04:00",
      targetChangeId: "activity-4",
    });

    expectFailure(rejected, "undo_not_permitted");
    expect(engine.exportState()).toEqual(before);
    expect(engine.plan.snapshot.assumptions[0]).toMatchObject({
      status: "unverified",
      evidence: [{ id: "post-verification-evidence" }],
    });

    const systemRejected = engine.undoLatest({
      expectedWorldRevision: 1,
      expectedPlanRevision: 4,
      actor: cedarPointSystemActor,
      occurredAt: "2026-09-15T22:06:30-04:00",
      targetChangeId: "activity-4",
    });
    expectFailure(systemRejected, "undo_not_permitted");
    if (!systemRejected.ok && systemRejected.error.code === "undo_not_permitted") {
      expect(systemRejected.error.actorKind).toBe("system");
    }
    expect(engine.exportState()).toEqual(before);

    unwrap(
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 4,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:07:00-04:00",
        targetChangeId: "activity-4",
      }),
    );
    expect(engine.plan.snapshot.assumptions[0]).toMatchObject({ status: "verified", evidence: [] });
  });

  it("rejects persisted agent compensation that impersonates an operator undo", async () => {
    const engine = createReadyEngine();
    unwrap(
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:04:00-04:00",
        targetChangeId: "activity-3",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: { createdBy: unknown }[];
      activityLedger: { actor: unknown }[];
    };
    const undoPlan = tampered.planHistory[3];
    const undoActivity = tampered.activityLedger[3];
    if (!undoPlan || !undoActivity) throw new Error("Expected a persisted operator undo.");
    undoPlan.createdBy = cedarPointPlanningAgent;
    undoActivity.actor = cedarPointPlanningAgent;

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["activityLedger", 3, "actor"],
        message:
          "An agent compensation may target only that same agent's immediately prior draft revision.",
      });
    }
  });

  it("rejects persisted system compensation that impersonates an operator undo", async () => {
    const engine = createReadyEngine();
    unwrap(
      engine.undoLatest({
        expectedWorldRevision: 1,
        expectedPlanRevision: 3,
        actor: cedarPointSupervisor,
        occurredAt: "2026-09-15T22:04:00-04:00",
        targetChangeId: "activity-3",
      }),
    );
    const tampered = JSON.parse(JSON.stringify(engine.exportState())) as {
      planHistory: { createdBy: unknown }[];
      activityLedger: { actor: unknown }[];
    };
    const undoPlan = tampered.planHistory[3];
    const undoActivity = tampered.activityLedger[3];
    if (!undoPlan || !undoActivity) throw new Error("Expected a persisted operator undo.");
    undoPlan.createdBy = cedarPointSystemActor;
    undoActivity.actor = cedarPointSystemActor;

    const hydrated = await hydrateCedarPoint(tampered);

    expectFailure(hydrated, "validation_failed");
    if (!hydrated.ok && hydrated.error.code === "validation_failed") {
      expect(hydrated.error.issues).toContainEqual({
        path: ["activityLedger", 3, "actor"],
        message: "A system actor cannot apply a compensating plan revision.",
      });
    }
  });

  it("keeps maximum-length undo labels within the persisted state contract", async () => {
    const engine = createCedarPointDemoEngine();
    unwrap(
      engine.replacePlan({
        expectedWorldRevision: 1,
        expectedPlanRevision: 1,
        actor: cedarPointPlanningAgent,
        occurredAt: "2026-09-15T21:52:00-04:00",
        plan: createCedarPointReadyDraft(engine.plan.snapshot),
        reason: "R".repeat(240),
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

    expect(engine.plan.reason.length).toBeLessThanOrEqual(240);
    expect(engine.activityLedger.at(-1)?.summary.length).toBeLessThanOrEqual(400);
    expect(engine.activityLedger.at(-1)?.reversibleChange?.label.length).toBeLessThanOrEqual(240);
    expect((await hydrateCedarPoint(engine.exportState())).ok).toBe(true);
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
    expectFailure(await hydrateCedarPoint(badFrom), "validation_failed");

    const badTo = JSON.parse(JSON.stringify(engine.exportState())) as MutableReversibleState;
    const badToActivity = badTo.activityLedger[1];
    if (!badToActivity?.reversibleChange) {
      throw new Error("Expected reversible activity metadata.");
    }
    badToActivity.reversibleChange.toRevision = 1;
    badToActivity.planRevision = 1;
    expectFailure(await hydrateCedarPoint(badTo), "validation_failed");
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

    expectFailure(await hydrateCedarPoint(tampered), "validation_failed");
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
    const hydrated = unwrap(await hydrateCedarPoint(serialized));

    expect(hydrated.exportState()).toEqual(engine.exportState());
    expect(hydrated.exportState().version).toBe(3);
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
    expectFailure(await hydrateCedarPoint(tampered), "validation_failed");

    const tamperedRehearsal = JSON.parse(JSON.stringify(engine.exportState())) as {
      rehearsalHistory: { metrics: { lateMinutes: number } }[];
    };
    const persistedRehearsal = tamperedRehearsal.rehearsalHistory[0];
    if (!persistedRehearsal) throw new Error("Expected a persisted rehearsal artifact.");
    persistedRehearsal.metrics.lateMinutes += 1;
    expectFailure(await hydrateCedarPoint(tamperedRehearsal), "validation_failed");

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
