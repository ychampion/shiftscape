import { describe, expect, it } from "vitest";

import {
  createRiversideWorld,
  riversideBaselinePlan,
  riversideGateBProposal,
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

function unwrap<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function expectFailure<T>(result: RoomResult<T>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

async function createEngine(): Promise<SiteRoomEngine> {
  return unwrap(
    await SiteRoomEngine.create({
      authorityPolicy,
      actorId: "room-system",
      occurredAt: "2026-08-26T17:40:00.000Z",
      world: createRiversideWorld(),
      plan: riversideBaselinePlan,
    }),
  );
}

function proposalCommand(engine: SiteRoomEngine, proposal: PlanProposal) {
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
      movements: proposal.plan.movements,
    },
    rationale: proposal.rationale,
    affectedObjectIds: proposal.affectedObjectIds,
    uncertainties: proposal.uncertainties,
  };
}

async function askGroundQuestion(engine: SiteRoomEngine) {
  return engine.askFieldQuestion({
    actorId: "codex-planning-agent",
    expectedWorldRevision: engine.world.revision,
    expectedPlanRevision: engine.plan.revision,
    occurredAt: "2026-08-26T17:43:00.000Z",
    questionKind: "ground_condition",
    targetId: "ground-east-frontage",
    question: "Can the Riverside Avenue frontage carry loaded mixers tomorrow morning?",
  });
}

describe("human-agent field questions", () => {
  it("persists a canonical agent question without changing physical or plan revisions", async () => {
    const engine = await createEngine();
    const beforeWorld = engine.world;
    const beforePlan = engine.plan;
    const beforeHumanAttempt = engine.exportState();

    expectFailure(
      await engine.askFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:42:00.000Z",
        questionKind: "gate_availability",
        targetId: "gate-b",
        question: "May I create an agent field question?",
      }),
      "actor_not_authorized",
    );
    expect(engine.exportState()).toEqual(beforeHumanAttempt);

    const question = unwrap(await askGroundQuestion(engine));
    expect(question).toMatchObject({
      id: "field-question-1",
      kind: "ground_condition",
      targetId: "ground-east-frontage",
      targetName: "East paved frontage",
      position: { x: 106_000, z: 42_500 },
      worldRevision: 12,
      planRevision: 4,
      status: "pending",
      allowedAnswers: {
        kind: "ground_condition",
        vehicleAccess: ["open", "closed"],
      },
    });
    expect(question.allowedAnswers).toMatchObject({
      conditions: ["paved", "compacted", "firm", "gravel", "soft", "waterlogged", "unstable"],
    });
    expect(question.questionDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(question.answer).toBeUndefined();
    expect(engine.world).toBe(beforeWorld);
    expect(engine.plan).toBe(beforePlan);
    expect(unwrap(engine.getContext("superintendent-maya-chen")).pendingFieldQuestion).toEqual(
      question,
    );
    expect(engine.exportState().activity.at(-1)).toMatchObject({
      type: "field_question_asked",
      actor: { kind: "agent" },
      fieldQuestionId: question.id,
      worldRevision: 12,
      planRevision: 4,
    });

    const beforeDuplicate = engine.exportState();
    expectFailure(await askGroundQuestion(engine), "invalid_operation");
    expect(engine.exportState()).toEqual(beforeDuplicate);
    expect((await SiteRoomEngine.hydrate(engine.exportState(), authorityPolicy)).ok).toBe(true);
  });

  it("accepts only a matching human answer, increments W once, and makes the proposal stale", async () => {
    const engine = await createEngine();
    await engine.createProposal(proposalCommand(engine, riversideGateBProposal));
    const question = unwrap(await askGroundQuestion(engine));

    const beforeAgentAnswer = engine.exportState();
    expectFailure(
      await engine.answerFieldQuestion({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: question.id,
        answer: {
          kind: "ground_condition",
          condition: "waterlogged",
          vehicleAccess: "closed",
          note: "Standing water was observed after the overnight storm.",
        },
      }),
      "human_world_edit_required",
    );
    expect(engine.exportState()).toEqual(beforeAgentAnswer);

    expectFailure(
      await engine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: question.id,
        answer: {
          kind: "gate_availability",
          state: "closed",
          note: "This answer is for a different physical fact.",
        },
      }),
      "invalid_operation",
    );

    const answered = unwrap(
      await engine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: question.id,
        answer: {
          kind: "ground_condition",
          condition: "waterlogged",
          vehicleAccess: "closed",
          note: "Standing water was observed after the overnight storm.",
        },
      }),
    );

    expect(answered).toMatchObject({
      status: "answered",
      answer: {
        value: {
          kind: "ground_condition",
          condition: "waterlogged",
          vehicleAccess: "closed",
        },
        worldEventId: "event-field-question-1-answer",
        worldRevision: 13,
      },
    });
    expect(answered.answer?.answerDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(engine.world.revision).toBe(13);
    expect(engine.plan.revision).toBe(5);
    expect(
      engine.world.snapshot.movementGraph.groundRegions.find(
        (region) => region.id === "ground-east-frontage",
      ),
    ).toMatchObject({ condition: "waterlogged", vehicleAccess: "closed" });
    expect(engine.world.snapshot.lockedConstraints).toContainEqual({
      id: "constraint-field-question-1",
      kind: "ground_condition",
      sourceEventId: "event-field-question-1-answer",
      groundRegionId: "ground-east-frontage",
      requiredCondition: "waterlogged",
      requiredVehicleAccess: "closed",
      locked: true,
    });
    expect(engine.world.sourceEvent?.changes).toEqual([
      {
        kind: "set_ground_condition",
        constraintId: "constraint-field-question-1",
        groundRegionId: "ground-east-frontage",
        condition: "waterlogged",
        vehicleAccess: "closed",
      },
    ]);
    expect(unwrap(engine.proposalFreshness(riversideGateBProposal.id))).toMatchObject({
      fresh: false,
      expectedWorldRevision: 12,
      actualWorldRevision: 13,
    });
    expect(unwrap(engine.getContext("codex-planning-agent")).pendingFieldQuestion).toBeUndefined();
    expectFailure(
      await engine.runRehearsal({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 13,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:45:00.000Z",
        target: "candidate",
      }),
      "plan_stale",
    );
  });

  it("supports a materially different gate answer and rejects kind-target mismatches", async () => {
    const engine = await createEngine();
    const beforeMismatch = engine.exportState();
    expectFailure(
      await engine.askFieldQuestion({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:42:00.000Z",
        questionKind: "ground_condition",
        targetId: "gate-b",
        question: "This target kind is intentionally wrong.",
      }),
      "not_found",
    );
    expect(engine.exportState()).toEqual(beforeMismatch);

    const question = unwrap(
      await engine.askFieldQuestion({
        actorId: "codex-planning-agent",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:43:00.000Z",
        questionKind: "gate_availability",
        targetId: "gate-b",
        question: "Will Gate B remain available throughout the concrete pour?",
      }),
    );
    expect(question.position).toEqual({ x: 105_000, z: 65_000 });
    expect(question.allowedAnswers).toEqual({
      kind: "gate_availability",
      states: ["open", "closed"],
    });

    unwrap(
      await engine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: question.id,
        answer: {
          kind: "gate_availability",
          state: "closed",
          note: "The hospital has reserved the frontage for ambulance access.",
        },
      }),
    );
    expect(engine.world.revision).toBe(13);
    expect(engine.world.snapshot.gates.find((gate) => gate.id === "gate-b")?.state).toBe("closed");
    expect(engine.world.sourceEvent?.changes).toHaveLength(1);
    expect(engine.world.snapshot.lockedConstraints).toContainEqual(
      expect.objectContaining({
        kind: "gate_state",
        gateId: "gate-b",
        requiredState: "closed",
      }),
    );
  });

  it("restores exact pre-answer site truth through guarded human undo", async () => {
    const engine = await createEngine();
    await engine.createProposal(proposalCommand(engine, riversideGateBProposal));
    const question = unwrap(await askGroundQuestion(engine));
    unwrap(
      await engine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: question.id,
        answer: {
          kind: "ground_condition",
          condition: "waterlogged",
          vehicleAccess: "closed",
          note: "Overnight storm left standing water.",
        },
      }),
    );
    const reversible = engine.getLatestReversibleChange();
    expect(reversible).toMatchObject({ kind: "world", fromRevision: 12, toRevision: 13 });

    const undo = unwrap(
      await engine.undoLatest({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 5,
        occurredAt: "2026-08-26T17:45:00.000Z",
        targetActivityId: reversible?.activityId,
        reason: "Survey corrected the frontage classification.",
      }),
    );
    expect(undo).toMatchObject({ kind: "world", restoredFromRevision: 12, restoredAsRevision: 14 });
    expect(
      engine.world.snapshot.movementGraph.groundRegions.find(
        (region) => region.id === "ground-east-frontage",
      ),
    ).toMatchObject({ condition: "paved", vehicleAccess: "open" });
    expect(engine.world.snapshot.lockedConstraints).toHaveLength(0);
    expect(engine.world.snapshot.revision).toBe(14);
    expect(engine.world.snapshot.planRevision).toBe(5);
    expect(engine.exportState().fieldQuestions[0]).toMatchObject({ status: "answered" });
    expect((await SiteRoomEngine.hydrate(engine.exportState(), authorityPolicy)).ok).toBe(true);
  });

  it("rejects stale answers and field-question record tampering during hydration", async () => {
    const engine = await createEngine();
    const question = unwrap(await askGroundQuestion(engine));
    await engine.applyWorldEvent({
      actorId: "superintendent-maya-chen",
      expectedWorldRevision: 12,
      expectedPlanRevision: 4,
      occurredAt: "2026-08-26T17:44:00.000Z",
      eventId: "event-unrelated-gate-lock",
      summary: "Lock Gate A open after the traffic-control check.",
      changes: [
        {
          kind: "set_gate_state",
          constraintId: "constraint-gate-a-open",
          gateId: "gate-a",
          state: "open",
        },
      ],
    });
    const beforeStaleAnswer = engine.exportState();
    expectFailure(
      await engine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 13,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:45:00.000Z",
        questionId: question.id,
        answer: {
          kind: "ground_condition",
          condition: "firm",
          vehicleAccess: "open",
          note: "The compaction test passed.",
        },
      }),
      "invalid_operation",
    );
    expect(engine.exportState()).toEqual(beforeStaleAnswer);

    const answeredEngine = await createEngine();
    const answeredQuestion = unwrap(await askGroundQuestion(answeredEngine));
    unwrap(
      await answeredEngine.answerFieldQuestion({
        actorId: "superintendent-maya-chen",
        expectedWorldRevision: 12,
        expectedPlanRevision: 4,
        occurredAt: "2026-08-26T17:44:00.000Z",
        questionId: answeredQuestion.id,
        answer: {
          kind: "ground_condition",
          condition: "firm",
          vehicleAccess: "open",
          note: "The compaction test passed.",
        },
      }),
    );
    const state = answeredEngine.exportState();
    expect((await SiteRoomEngine.hydrate(state, authorityPolicy)).ok).toBe(true);

    const targetTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    targetTamper.fieldQuestions[0]!.position.x += 1;
    expectFailure(await SiteRoomEngine.hydrate(targetTamper, authorityPolicy), "validation_failed");

    const allowedTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    if (allowedTamper.fieldQuestions[0]?.allowedAnswers.kind !== "ground_condition") {
      throw new Error("Expected a ground-condition field question.");
    }
    allowedTamper.fieldQuestions[0].allowedAnswers.conditions.reverse();
    expectFailure(
      await SiteRoomEngine.hydrate(allowedTamper, authorityPolicy),
      "validation_failed",
    );

    const answerTamper = structuredClone(state) as unknown as Mutable<SiteRoomState>;
    if (answerTamper.fieldQuestions[0]?.answer === undefined) {
      throw new Error("Expected an answered field question.");
    }
    answerTamper.fieldQuestions[0].answer.value.note = "Altered field evidence.";
    expectFailure(await SiteRoomEngine.hydrate(answerTamper, authorityPolicy), "validation_failed");
  });
});
