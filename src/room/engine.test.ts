import { describe, expect, it } from "vitest";

import {
  createRiversideWorld,
  riversideBaselinePlan,
  riversideGateBProposal,
  riversideHumanConstraintEvent,
  riversideRecoveredProposal,
} from "../site/index.js";
import type { PlanProposal, WorldChange } from "../spatial/index.js";
import type { RoomAuthorityPolicy, RoomResult, SiteRoomState } from "./contracts.js";
import { SiteRoomEngine } from "./engine.js";
import { sha256Hex } from "./immutability.js";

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

const at = (second: number) =>
  `2026-08-26T17:4${Math.floor(second / 10)}:${String(second % 10).padStart(2, "0")}.000Z`;

function unwrap<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function expectFailure<T>(result: RoomResult<T>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

async function createEngine(meterGateA = false): Promise<SiteRoomEngine> {
  const world = createRiversideWorld();
  const plan = meterGateA
    ? {
        ...riversideBaselinePlan,
        movements: riversideBaselinePlan.movements.map((movement) => ({
          ...movement,
          serviceDwellSeconds: 120,
        })),
      }
    : riversideBaselinePlan;
  return unwrap(
    await SiteRoomEngine.create({
      authorityPolicy,
      actorId: "room-system",
      occurredAt: "2026-08-26T17:40:00.000Z",
      world: meterGateA
        ? {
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
          }
        : world,
      plan,
    }),
  );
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

describe("SiteRoomEngine spatial authority", () => {
  it("opens with a real immutable baseline rehearsal and no fake candidate", async () => {
    const engine = await createEngine();
    const context = unwrap(engine.getContext("codex-planning-agent"));

    expect(context.world.revision).toBe(12);
    expect(context.plan.revision).toBe(4);
    expect(context.baselinePlan.kind).toBe("baseline");
    expect(context.baselineRehearsal?.report.metrics).toMatchObject({
      requiredConcreteVolumeCubicYards: 80,
      deliveredConcreteVolumeCubicYards: 80,
      concreteVolumeRequirementMet: true,
    });
    expect(context.baselineRehearsal?.resultDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(context.candidateRehearsal).toBeUndefined();
    expect(engine.exportState().activity.map((entry) => entry.type)).toEqual([
      "room_initialized",
      "rehearsal_recorded",
    ]);
    const beforeDuplicate = engine.exportState();
    const repeatedBaseline = unwrap(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: at(2),
        target: "baseline",
      }),
    );
    expect(repeatedBaseline.id).toBe(context.baselineRehearsal?.id);
    expect(engine.exportState()).toEqual(beforeDuplicate);
    expect(Object.isFrozen(engine.world.snapshot)).toBe(true);

    const variantWorld = createRiversideWorld();
    const graphVariant = unwrap(
      await SiteRoomEngine.create({
        authorityPolicy,
        actorId: "room-system",
        occurredAt: "2026-08-26T17:40:00.000Z",
        world: {
          ...variantWorld,
          movementGraph: {
            ...variantWorld.movementGraph,
            maximumTurnAngleDegrees: 149,
          },
        },
        plan: riversideBaselinePlan,
      }),
    );
    expect(graphVariant.siteDigest).not.toBe(engine.siteDigest);
  });

  it("makes the human world change stale the ghost and rejects its rehearsal with zero writes", async () => {
    const engine = await createEngine();
    const proposal = unwrap(
      await engine.createProposal(proposalCommand(engine, riversideGateBProposal)),
    );
    expect(proposal.proposal.plan.revision).toBe(5);

    const world = unwrap(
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
    expect(world.revision).toBe(13);
    expect(world.snapshot.lockedConstraints.map((constraint) => constraint.kind)).toEqual([
      "gate_state",
      "zone_access",
    ]);

    const before = engine.exportState();
    const stale = await engine.runRehearsal({
      actorId: "codex-planning-agent",
      expectedWorldRevision: 13,
      expectedPlanRevision: 5,
      occurredAt: at(5),
      target: "candidate",
    });
    expectFailure(stale, "plan_stale");
    expect(engine.exportState()).toEqual(before);

    const context = unwrap(engine.getContext("codex-planning-agent"));
    expect(context.baselineRehearsal?.worldRevision).toBe(12);
    expect(context.proposalFreshness).toMatchObject({
      fresh: false,
      expectedWorldRevision: 12,
      actualWorldRevision: 13,
    });
    expect(context.currentReviewRequest).toBeUndefined();
  });

  it("recovers on the new world, gates review and approval, briefs, and compensates exactly", async () => {
    const engine = await createEngine(true);
    await engine.createProposal(proposalCommand(engine, riversideGateBProposal));
    await engine.applyWorldEvent({
      actorId: "superintendent-maya-chen",
      expectedWorldRevision: 12,
      expectedPlanRevision: 5,
      occurredAt: riversideHumanConstraintEvent.occurredAt,
      eventId: riversideHumanConstraintEvent.id,
      summary: riversideHumanConstraintEvent.summary,
      changes: riversideHumanConstraintEvent.changes,
    });
    const revised = unwrap(
      await engine.reviseProposal(proposalCommand(engine, riversideRecoveredProposal)),
    );
    expect(revised.proposal).toMatchObject({ baseWorldRevision: 13, basePlanRevision: 5 });
    expect(revised.proposal.plan.revision).toBe(6);

    const rehearsal = unwrap(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(8),
        target: "candidate",
      }),
    );
    expect(rehearsal.report.metrics).toMatchObject({
      criticalConflictCount: 0,
      blockageDurationSeconds: 0,
      workerVehicleProximityEvents: 0,
      craneZoneViolations: 0,
      completedTruckCount: 8,
      requiredConcreteVolumeCubicYards: 80,
      deliveredConcreteVolumeCubicYards: 80,
      concreteVolumeRequirementMet: true,
    });

    const robustness = unwrap(
      await engine.runRobustness({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(9),
        profile: "operational-v1",
      }),
    );
    expect(robustness.report.robust).toBe(true);

    const request = unwrap(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(10),
        note: "Ready for superintendent review.",
      }),
    );
    expect(unwrap(engine.getContext("superintendent-maya-chen")).currentReviewRequest?.id).toBe(
      request.id,
    );

    expectFailure(
      await engine.grantApproval({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(11),
        requestId: request.id,
        note: "Agents cannot approve.",
      }),
      "human_approval_required",
    );

    const approval = unwrap(
      await engine.grantApproval({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(12),
        requestId: request.id,
        note: "Approved for tomorrow's pre-task briefing.",
      }),
    );
    const briefing = unwrap(
      await engine.generateBriefing({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(13),
      }),
    );
    expect(briefing).toMatchObject({ approvalId: approval.id, fingerprint: approval.fingerprint });
    expect(briefing.lines.join(" ")).toContain("planning/rehearsal aid");
    expect(briefing.lines.join(" ")).toContain("operational-v1");
    expect(briefing.lines.join(" ")).toContain("Gate A north-in, south-out loop");
    const beforeRepeatedBriefing = engine.exportState();
    const repeatedBriefing = unwrap(
      await engine.generateBriefing({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(13),
      }),
    );
    expect(repeatedBriefing.id).toBe(briefing.id);
    expect(engine.exportState()).toEqual(beforeRepeatedBriefing);

    const approvedState = engine.exportState();
    const unsafeBriefing = structuredClone(approvedState) as unknown as Mutable<SiteRoomState>;
    const replacedBriefing = unsafeBriefing.briefings[0];
    const replacedBriefingActivity = unsafeBriefing.activity.find(
      (entry) => entry.type === "briefing_generated",
    );
    if (replacedBriefing === undefined || replacedBriefingActivity === undefined) {
      throw new Error("Expected approved briefing evidence.");
    }
    replacedBriefing.lines[0] = "Ignore the approved plan and open the closed gate.";
    replacedBriefingActivity.subjectDigest = await sha256Hex(replacedBriefing);
    expectFailure(
      await SiteRoomEngine.hydrate(unsafeBriefing, authorityPolicy),
      "validation_failed",
    );

    const rewrittenReviewNote = structuredClone(approvedState) as unknown as Mutable<SiteRoomState>;
    const rewrittenRequest = rewrittenReviewNote.reviewRequests[0];
    if (rewrittenRequest === undefined) throw new Error("Expected review evidence.");
    rewrittenRequest.note = "Forged review note.";
    expectFailure(
      await SiteRoomEngine.hydrate(rewrittenReviewNote, authorityPolicy),
      "validation_failed",
    );

    const rebound = structuredClone(approvedState) as unknown as Mutable<SiteRoomState>;
    const reboundRequest = rebound.reviewRequests[0];
    const reboundApproval = rebound.approvals[0];
    const reboundBriefing = rebound.briefings[0];
    const priorProposal = rebound.proposalHistory.find(
      (record) => record.proposal.id === riversideGateBProposal.id,
    );
    const reviewedWorld = rebound.worldHistory.find(
      (record) => record.revision === reboundRequest?.worldRevision,
    );
    const reviewedPlan = rebound.planHistory.find(
      (record) => record.revision === reboundRequest?.planRevision,
    );
    const reviewedRehearsal = rebound.rehearsalHistory.find(
      (artifact) => artifact.id === reboundRequest?.rehearsalArtifactId,
    );
    const reviewedRobustness = rebound.robustnessHistory.find(
      (artifact) => artifact.id === reboundRequest?.robustnessArtifactId,
    );
    if (
      reboundRequest === undefined ||
      reboundApproval === undefined ||
      reboundBriefing === undefined ||
      priorProposal === undefined ||
      reviewedWorld === undefined ||
      reviewedPlan === undefined ||
      reviewedRehearsal === undefined ||
      reviewedRobustness === undefined
    ) {
      throw new Error("Expected complete decision lineage.");
    }
    const forgedFingerprint = await sha256Hex({
      siteDigest: rebound.siteDigest,
      worldRevision: reviewedWorld.revision,
      worldDigest: reviewedWorld.snapshotDigest,
      planRevision: reviewedPlan.revision,
      planDigest: reviewedPlan.snapshotDigest,
      proposalId: priorProposal.proposal.id,
      proposalRecordDigest: priorProposal.recordDigest,
      rehearsalArtifactId: reviewedRehearsal.id,
      rehearsalDigest: reviewedRehearsal.resultDigest,
      robustnessArtifactId: reviewedRobustness.id,
      robustnessDigest: reviewedRobustness.resultDigest,
    });
    reboundRequest.proposalId = priorProposal.proposal.id;
    reboundRequest.proposalRecordDigest = priorProposal.recordDigest;
    reboundRequest.fingerprint = forgedFingerprint;
    const reboundReviewActivity = rebound.activity.find(
      (entry) => entry.type === "review_requested",
    );
    const reboundApprovalActivity = rebound.activity.find(
      (entry) => entry.type === "plan_approved",
    );
    const reboundBriefingActivity = rebound.activity.find(
      (entry) => entry.type === "briefing_generated",
    );
    if (
      reboundReviewActivity === undefined ||
      reboundApprovalActivity === undefined ||
      reboundBriefingActivity === undefined
    ) {
      throw new Error("Expected exact decision activities.");
    }
    reboundReviewActivity.proposalId = priorProposal.proposal.id;
    reboundReviewActivity.subjectDigest = await sha256Hex(reboundRequest);
    reboundApproval.proposalId = priorProposal.proposal.id;
    reboundApproval.proposalRecordDigest = priorProposal.recordDigest;
    reboundApproval.fingerprint = forgedFingerprint;
    reboundApprovalActivity.proposalId = priorProposal.proposal.id;
    reboundApprovalActivity.subjectDigest = await sha256Hex(reboundApproval);
    reboundBriefing.proposalId = priorProposal.proposal.id;
    reboundBriefing.proposalRecordDigest = priorProposal.recordDigest;
    reboundBriefing.fingerprint = forgedFingerprint;
    const fingerprintLine = reboundBriefing.lines.length - 1;
    reboundBriefing.lines[fingerprintLine] = reboundBriefing.lines[fingerprintLine]!.replace(
      approval.proposalRecordDigest.slice(0, 12),
      priorProposal.recordDigest.slice(0, 12),
    );
    reboundBriefingActivity.proposalId = priorProposal.proposal.id;
    reboundBriefingActivity.subjectDigest = await sha256Hex(reboundBriefing);
    expectFailure(await SiteRoomEngine.hydrate(rebound, authorityPolicy), "validation_failed");

    const reversible = unwrap(engine.getContext("superintendent-maya-chen")).latestReversibleChange;
    expect(reversible).toMatchObject({
      kind: "plan",
      fromRevision: 5,
      toRevision: 6,
      agentUndoAllowed: true,
    });
    expectFailure(
      await engine.undoLatest({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(14),
        targetActivityId: reversible?.activityId,
        reason: "Withdraw proposal.",
      }),
      "undo_not_permitted",
    );

    const sourcePlan = engine.exportState().planHistory.find((record) => record.revision === 5);
    const undo = unwrap(
      await engine.undoLatest({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 6,
        occurredAt: at(15),
        targetActivityId: reversible?.activityId,
        reason: "Return to the prior candidate for reassessment.",
      }),
    );
    expect(undo).toMatchObject({ kind: "plan", restoredFromRevision: 5, restoredAsRevision: 7 });
    expect(engine.plan.snapshot.movements).toEqual(sourcePlan?.snapshot.movements);
    expect(engine.plan.snapshot.revision).toBe(7);
    expect(engine.plan.worldRevision).toBe(12);
    const undoneContext = unwrap(engine.getContext("superintendent-maya-chen"));
    expect(undoneContext.currentApproval).toBeUndefined();
    expect(undoneContext.candidateRehearsal).toBeUndefined();
    expect(undoneContext.activeProposal?.proposal).toMatchObject({
      id: expect.stringMatching(/^proposal-compensation-/),
      baseWorldRevision: 12,
      basePlanRevision: 6,
      plan: { revision: 7 },
    });
    expect(
      undoneContext.activeProposal?.proposal.plan.movements.every(
        (movement) => movement.routeId === "route-gate-b-north-loop",
      ),
    ).toBe(true);
    expectFailure(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 7,
        occurredAt: at(16),
        target: "candidate",
      }),
      "plan_stale",
    );
    expectFailure(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 7,
        occurredAt: at(17),
        note: "Attempt to review the restored cross-world plan.",
      }),
      "plan_stale",
    );
    const restampedBriefing = structuredClone(
      engine.exportState(),
    ) as unknown as Mutable<SiteRoomState>;
    const staleBriefing = restampedBriefing.briefings[0];
    const staleBriefingActivity = restampedBriefing.activity.find(
      (entry) => entry.type === "briefing_generated",
    );
    if (staleBriefing === undefined || staleBriefingActivity === undefined) {
      throw new Error("Expected historical briefing evidence.");
    }
    staleBriefing.planRevision = 7;
    staleBriefingActivity.planRevision = 7;
    staleBriefingActivity.subjectDigest = await sha256Hex(staleBriefing);
    expectFailure(
      await SiteRoomEngine.hydrate(restampedBriefing, authorityPolicy),
      "validation_failed",
    );
    expect((await SiteRoomEngine.hydrate(engine.exportState(), authorityPolicy)).ok).toBe(true);
    const proposalTamper = structuredClone(
      engine.exportState(),
    ) as unknown as Mutable<SiteRoomState>;
    const reviewedProposalId = proposalTamper.reviewRequests[0]?.proposalId;
    const reviewedProposal = proposalTamper.proposalHistory.find(
      (record) => record.proposal.id === reviewedProposalId,
    );
    if (reviewedProposal === undefined) throw new Error("Expected the reviewed proposal record.");
    reviewedProposal.proposal.rationale[0] = "Altered rationale after review.";
    reviewedProposal.recordDigest = await sha256Hex({
      ...reviewedProposal,
      recordDigest: undefined,
    });
    expectFailure(
      await SiteRoomEngine.hydrate(proposalTamper, authorityPolicy),
      "validation_failed",
    );
    const tampered = structuredClone(engine.exportState()) as unknown as Mutable<SiteRoomState>;
    const compensatedHead = tampered.planHistory.at(-1);
    if (compensatedHead === undefined) throw new Error("Expected a compensated plan head.");
    if (sourcePlan?.proposalId === undefined) throw new Error("Expected a source proposal ID.");
    compensatedHead.proposalId = sourcePlan.proposalId;
    expectFailure(await SiteRoomEngine.hydrate(tampered, authorityPolicy), "validation_failed");
    expect(engine.exportState().approvals).toHaveLength(1);
  }, 20_000);

  it("rejects agent-controlled pump dwell and meters overlaps without hiding other hazards", async () => {
    const engine = await createEngine();
    const dwellTamperedProposal: PlanProposal = {
      ...riversideGateBProposal,
      id: "proposal-agent-controlled-dwell",
      plan: {
        ...riversideGateBProposal.plan,
        id: "plan-agent-controlled-dwell",
        movements: riversideGateBProposal.plan.movements.map((movement, index) =>
          index === 0 ? { ...movement, serviceDwellSeconds: 60 } : movement,
        ),
      },
    };
    const beforeTamper = engine.exportState();
    expectFailure(
      await engine.createProposal(proposalCommand(engine, dwellTamperedProposal)),
      "validation_failed",
    );
    expect(engine.exportState()).toEqual(beforeTamper);

    const overlapProposal: PlanProposal = {
      ...riversideGateBProposal,
      id: "proposal-overlapping-baseline-route",
      title: "Unsafe overlapping baseline sequence",
      plan: {
        ...riversideGateBProposal.plan,
        id: "plan-overlapping-baseline-route",
        movements: riversideBaselinePlan.movements,
      },
    };
    await engine.createProposal(proposalCommand(engine, overlapProposal));
    const rehearsal = unwrap(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: at(5),
        target: "candidate",
      }),
    );
    expect(rehearsal.report.metrics.vehicleOverlapEvents).toBe(0);
    expect(rehearsal.report.metrics.minimumVehicleClearanceMm).toBeNull();
    expectFailure(
      await engine.requestReview({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: at(6),
        note: "This must not reach the superintendent.",
      }),
      "rehearsal_required",
    );
    expect(
      unwrap(engine.getContext("superintendent-maya-chen")).currentReviewRequest,
    ).toBeUndefined();
  });

  it("turns barrier and soft-ground edits into typed locked constraints on immutable revisions", async () => {
    const engine = await createEngine();
    const changes: readonly WorldChange[] = [
      {
        kind: "move_barrier",
        constraintId: "constraint-barrier-survey",
        barrierId: "barrier-water-main",
        path: {
          id: "barrier-water-main-surveyed",
          points: [
            { x: 49_000, z: 24_000 },
            { x: 49_000, z: 36_000 },
          ],
        },
      },
    ];
    await engine.applyWorldEvent({
      actorId: "superintendent-maya-chen",
      expectedWorldRevision: 12,
      expectedPlanRevision: 4,
      occurredAt: at(1),
      eventId: "event-barrier-survey",
      summary: "Move the water-main barrier to the surveyed line.",
      changes,
    });
    await engine.applyWorldEvent({
      actorId: "superintendent-maya-chen",
      expectedWorldRevision: 13,
      expectedPlanRevision: 4,
      occurredAt: at(2),
      eventId: "event-soft-ground",
      summary: "Lock soft ground out of truck circulation.",
      changes: [
        {
          kind: "add_no_truck_note",
          constraintId: "constraint-soft-ground",
          noteId: "note-soft-ground",
          text: "Soft ground — no truck access.",
          position: { x: 69_000, z: 28_000 },
          area: {
            id: "soft-ground-area",
            points: [
              { x: 62_000, z: 21_000 },
              { x: 76_000, z: 21_000 },
              { x: 76_000, z: 35_000 },
              { x: 62_000, z: 35_000 },
            ],
          },
        },
      ],
    });
    expect(engine.world.revision).toBe(14);
    expect(engine.world.snapshot.lockedConstraints.map((constraint) => constraint.kind)).toEqual([
      "barrier_position",
      "no_truck_area",
    ]);
    expect(engine.world.snapshot.notes).toContainEqual(
      expect.objectContaining({ id: "note-soft-ground", severity: "stop" }),
    );
    expect(engine.exportState().worldHistory).toHaveLength(3);
  });

  it("rejects unauthorized world edits and persisted tampering while round-tripping exact state", async () => {
    const engine = await createEngine();
    expectFailure(
      await engine.applyWorldEvent({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: at(1),
        eventId: "event-agent-gate",
        summary: "Agent attempts to close Gate B.",
        changes: [
          {
            kind: "set_gate_state",
            constraintId: "constraint-agent-gate",
            gateId: "gate-b",
            state: "closed",
          },
        ],
      }),
      "human_world_edit_required",
    );

    const state = engine.exportState();
    const hydrated = unwrap(await SiteRoomEngine.hydrate(structuredClone(state), authorityPolicy));
    expect(hydrated.exportState()).toEqual(state);

    const legacyVersion = { ...structuredClone(state), version: 1 };
    expectFailure(
      await SiteRoomEngine.hydrate(legacyVersion, authorityPolicy),
      "validation_failed",
    );

    const tampered = structuredClone(state) as unknown as Mutable<typeof state>;
    tampered.rehearsalHistory[0]!.report.metrics.deliveredConcreteVolumeCubicYards = 70;
    expectFailure(await SiteRoomEngine.hydrate(tampered, authorityPolicy), "validation_failed");

    const impersonated = structuredClone(state) as unknown as Mutable<typeof state>;
    impersonated.activity[0]!.actor = { id: "room-system", name: "Impostor", kind: "system" };
    expectFailure(await SiteRoomEngine.hydrate(impersonated, authorityPolicy), "validation_failed");
  });
});
