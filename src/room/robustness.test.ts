import { describe, expect, it } from "vitest";

import {
  createRiversideWorld,
  riversideBaselinePlan,
  riversideGateBProposal,
  riversideHumanConstraintEvent,
  riversideRecoveredProposal,
} from "../site/index.js";
import type { PlanProposal } from "../spatial/index.js";
import type { RoomAuthorityPolicy, RoomResult, SiteRoomState } from "./contracts.js";
import { SiteRoomEngine } from "./engine.js";

type Mutable<T> = T extends readonly (infer Item)[]
  ? Mutable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Mutable<T[Key]> }
    : T;

const authorityPolicy: RoomAuthorityPolicy = {
  id: "riverside-room-authority",
  version: 1,
  actors: [
    { id: "superintendent-maya-chen", name: "Maya Chen", kind: "human" },
    { id: "codex-planning-agent", name: "Codex planning agent", kind: "agent" },
    { id: "room-system", name: "Shiftscape room", kind: "system" },
  ],
};

function at(offsetSeconds: number): string {
  return new Date(Date.parse("2026-08-26T17:40:00.000Z") + offsetSeconds * 1_000).toISOString();
}

function unwrap<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function expectFailure<T>(result: RoomResult<T>, code: string, reason?: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.code).toBe(code);
    if (reason !== undefined && "reason" in result.error) expect(result.error.reason).toBe(reason);
  }
}

function proposalCommand(engine: SiteRoomEngine, proposal: PlanProposal) {
  const metered = engine.world.snapshot.pourRequirement.plannedPumpRateCubicYardsPerHour === 300;
  return {
    actorId: "codex-planning-agent",
    expectedWorldRevision: engine.world.revision,
    expectedPlanRevision: engine.plan.revision,
    occurredAt: proposal.createdAt,
    proposalId: proposal.id,
    title: proposal.title,
    plan: {
      id: proposal.plan.id,
      title: proposal.plan.title,
      routeCompositions: proposal.plan.composedRoutes.map(({ id, name, edgeIds }) => ({
        id,
        name,
        edgeIds,
      })),
      movements: proposal.plan.movements.map((movement, index) =>
        metered
          ? {
              ...movement,
              scheduledArrivalSecond: index * 600,
              serviceDwellSeconds: 120,
            }
          : movement,
      ),
    },
    rationale: proposal.rationale,
    affectedObjectIds: proposal.affectedObjectIds,
    uncertainties: proposal.uncertainties,
  };
}

async function createEngine(horizonSeconds = 7_200): Promise<SiteRoomEngine> {
  const world = createRiversideWorld();
  const baselinePlan = {
    ...riversideBaselinePlan,
    movements: riversideBaselinePlan.movements.map((movement) => ({
      ...movement,
      serviceDwellSeconds: 120,
    })),
  };
  return unwrap(
    await SiteRoomEngine.create({
      authorityPolicy,
      actorId: "room-system",
      occurredAt: at(0),
      world: {
        ...world,
        gates: world.gates.map((gate) =>
          gate.id === "gate-a" ? { ...gate, entryHeadwaySeconds: 1 } : gate,
        ),
        trucks: world.trucks.map((truck) => ({
          ...truck,
          arrivalWindow: { startSecond: 0, endSecond: 6_500 },
        })),
        pourRequirement: {
          ...world.pourRequirement,
          plannedPumpRateCubicYardsPerHour: 300,
        },
        settings: {
          ...world.settings,
          horizonSeconds,
        },
      },
      plan: baselinePlan,
    }),
  );
}

async function prepareRecoveredEngine(horizonSeconds = 7_200): Promise<SiteRoomEngine> {
  const engine = await createEngine(horizonSeconds);
  unwrap(await engine.createProposal(proposalCommand(engine, riversideGateBProposal)));
  unwrap(
    await engine.applyWorldEvent({
      actorId: "superintendent-maya-chen",
      expectedWorldRevision: 12,
      expectedPlanRevision: 5,
      occurredAt: riversideHumanConstraintEvent.occurredAt,
      eventId: riversideHumanConstraintEvent.id,
      summary: riversideHumanConstraintEvent.summary,
      changes: riversideHumanConstraintEvent.changes,
    }),
  );
  unwrap(await engine.reviseProposal(proposalCommand(engine, riversideRecoveredProposal)));
  unwrap(
    await engine.runRehearsal({
      actorId: "codex-planning-agent",
      expectedWorldRevision: 13,
      expectedPlanRevision: 6,
      occurredAt: at(8),
      target: "candidate",
    }),
  );
  return engine;
}

function robustnessCommand(engine: SiteRoomEngine, occurredAt = at(9)) {
  return {
    actorId: "codex-planning-agent",
    expectedWorldRevision: engine.world.revision,
    expectedPlanRevision: engine.plan.revision,
    occurredAt,
    profile: "operational-v1" as const,
  };
}

describe("SiteRoomEngine operational robustness authority", () => {
  it("records deterministic agent-only evidence once and exposes the current artifact", async () => {
    const engine = await prepareRecoveredEngine();
    const beforeUnauthorized = engine.exportState();
    expectFailure(
      await engine.runRobustness({
        ...robustnessCommand(engine),
        actorId: "superintendent-maya-chen",
      }),
      "actor_not_authorized",
    );
    expect(engine.exportState()).toEqual(beforeUnauthorized);

    const artifact = unwrap(await engine.runRobustness(robustnessCommand(engine)));
    expect(artifact).toMatchObject({
      id: "robustness-1",
      proposalId: riversideRecoveredProposal.id,
      worldRevision: 13,
      planRevision: 6,
      report: {
        profile: "operational-v1",
        robust: true,
        scenarioCount: 10,
        passedScenarioCount: 10,
      },
    });
    expect(artifact.resultDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(engine.stateStamp.robustnessCount).toBe(1);
    expect(unwrap(engine.getContext("superintendent-maya-chen")).currentRobustness?.id).toBe(
      artifact.id,
    );

    const afterFirst = engine.exportState();
    const duplicate = unwrap(await engine.runRobustness(robustnessCommand(engine, at(20))));
    expect(duplicate).toEqual(artifact);
    expect(engine.exportState()).toEqual(afterFirst);
    expect(afterFirst.activity.at(-1)).toMatchObject({
      type: "robustness_recorded",
      robustnessArtifactId: artifact.id,
      proposalId: riversideRecoveredProposal.id,
    });
    expect((await SiteRoomEngine.hydrate(afterFirst, authorityPolicy)).ok).toBe(true);
  }, 20_000);

  it("blocks review for missing and stale robustness, then binds current evidence", async () => {
    const engine = await prepareRecoveredEngine();
    expectFailure(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(9),
        note: "Missing robustness must block review.",
      }),
      "robustness_required",
      "missing",
    );
    unwrap(await engine.runRobustness(robustnessCommand(engine, at(10))));

    const nextProposal: PlanProposal = {
      ...riversideRecoveredProposal,
      id: "proposal-recovered-second-composition",
      title: "Recompiled Gate A recovery",
      createdAt: at(11),
      baseWorldRevision: 13,
      basePlanRevision: 6,
      plan: {
        ...riversideRecoveredProposal.plan,
        id: "plan-recovered-second-composition",
        title: "Recompiled Gate A recovery",
        revision: 7,
      },
    };
    unwrap(await engine.reviseProposal(proposalCommand(engine, nextProposal)));
    unwrap(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 7,
        occurredAt: at(12),
        target: "candidate",
      }),
    );
    expectFailure(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 7,
        occurredAt: at(13),
        note: "Old P6 robustness cannot authorize P7.",
      }),
      "robustness_required",
      "stale",
    );

    const current = unwrap(await engine.runRobustness(robustnessCommand(engine, at(14))));
    const request = unwrap(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 7,
        occurredAt: at(15),
        note: "Nominal and robustness evidence are current.",
      }),
    );
    expect(request.robustnessArtifactId).toBe(current.id);
  }, 30_000);

  it("blocks review when a bounded operational condition fails", async () => {
    const engine = await prepareRecoveredEngine(4_900);
    const artifact = unwrap(await engine.runRobustness(robustnessCommand(engine)));

    expect(artifact.report.nominalSummary.passed).toBe(true);
    expect(artifact.report.robust).toBe(false);
    expect(artifact.report.passedScenarioCount).toBeLessThan(artifact.report.scenarioCount);
    expectFailure(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(10),
        note: "A failed delay condition must not reach approval.",
      }),
      "robustness_required",
      "rejected",
    );
  }, 20_000);

  it("rejects robustness report, digest, and activity tampering during hydration", async () => {
    const engine = await prepareRecoveredEngine();
    unwrap(await engine.runRobustness(robustnessCommand(engine)));
    const state = engine.exportState();

    const reportTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    reportTamper.robustnessHistory[0]!.report.passedScenarioCount = 0;
    expectFailure(await SiteRoomEngine.hydrate(reportTamper, authorityPolicy), "validation_failed");

    const digestTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    digestTamper.robustnessHistory[0]!.resultDigest = "0".repeat(64);
    expectFailure(await SiteRoomEngine.hydrate(digestTamper, authorityPolicy), "validation_failed");

    const activityTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    const activity = activityTamper.activity.find((entry) => entry.type === "robustness_recorded");
    if (activity === undefined) throw new Error("Expected robustness activity.");
    activity.summary = "Altered robustness evidence.";
    expectFailure(
      await SiteRoomEngine.hydrate(activityTamper, authorityPolicy),
      "validation_failed",
    );
  }, 30_000);
});
