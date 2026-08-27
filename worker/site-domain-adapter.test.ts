import { describe, expect, it } from "vitest";

import type { RehearsalArtifact, RobustnessArtifact, RoomContext } from "../src/room/contracts.js";
import { createRiversideScenario, riversideGateBProposal } from "../src/site/riverside.js";
import { groupHazardEpisodes } from "../src/spatial/hazard-episodes.js";
import type { RobustnessReport } from "../src/spatial/robustness.js";
import { runSimulation } from "../src/spatial/simulation.js";
import {
  mapAnswerFieldQuestion,
  mapAskFieldQuestion,
  mapCreateProposal,
  mapHumanWorldEvent,
  mapRunRobustness,
  projectCompactMutation,
  projectCompactRobustnessEvidence,
  projectCompactSiteState,
  projectFocusRehearsalEvent,
  projectFullSiteContext,
  projectMovementGraph,
  toSiteWireValue,
} from "./site-domain-adapter.js";

const actor = { id: "system", name: "Shiftscape", kind: "system" } as const;
const riversideScenario = createRiversideScenario();

function createContextFixture(): RoomContext {
  const world = {
    revision: riversideScenario.initialWorld.revision,
    snapshot: riversideScenario.initialWorld,
    snapshotDigest: "w".repeat(64),
    createdAt: "2026-08-26T05:00:00.000Z",
    createdBy: actor,
    reason: "Seed Riverside.",
  };
  const plan = {
    revision: riversideScenario.baselinePlan.revision,
    worldRevision: riversideScenario.initialWorld.revision,
    snapshot: riversideScenario.baselinePlan,
    snapshotDigest: "p".repeat(64),
    createdAt: "2026-08-26T05:00:00.000Z",
    createdBy: actor,
    reason: "Issued pour plan.",
    kind: "baseline" as const,
  };
  const baselineRehearsal: RehearsalArtifact = {
    id: "rehearsal-baseline",
    occurredAt: "2026-08-26T05:00:00.000Z",
    createdBy: actor,
    siteDigest: "s".repeat(64),
    worldRevision: riversideScenario.initialWorld.revision,
    planRevision: riversideScenario.baselinePlan.revision,
    worldDigest: world.snapshotDigest,
    planDigest: plan.snapshotDigest,
    report: runSimulation(riversideScenario.initialWorld, riversideScenario.baselinePlan),
    resultDigest: "r".repeat(64),
  };
  return {
    siteDigest: "s".repeat(64),
    world,
    plan,
    baselinePlan: plan,
    baselineRehearsal,
    latestRehearsal: baselineRehearsal,
    fieldQuestions: [],
    lockedConstraintCount: 0,
  };
}

const contextFixture = createContextFixture();

function context(): RoomContext {
  return structuredClone(contextFixture);
}

function withGateBCandidate(current: RoomContext): RoomContext {
  const candidate: RehearsalArtifact = {
    id: "rehearsal-gate-b",
    proposalId: riversideGateBProposal.id,
    occurredAt: "2026-08-26T05:02:00.000Z",
    createdBy: actor,
    siteDigest: current.siteDigest,
    worldRevision: riversideScenario.initialWorld.revision,
    planRevision: riversideGateBProposal.plan.revision,
    worldDigest: current.world.snapshotDigest,
    planDigest: "c".repeat(64),
    report: runSimulation(riversideScenario.initialWorld, riversideGateBProposal.plan),
    resultDigest: "q".repeat(64),
  };
  return { ...current, candidateRehearsal: candidate, latestRehearsal: candidate };
}

function robustnessArtifact(current: RoomContext): RobustnessArtifact {
  const nominalReport = current.baselineRehearsal?.report;
  if (nominalReport === undefined) throw new Error("Expected a baseline robustness fixture.");
  const nominalSummary: RobustnessReport["nominalSummary"] = {
    id: "nominal",
    label: "Nominal plan",
    nominal: true,
    passed: false,
    failureCodes: ["critical_hazard"],
    hazardEpisodeCount: 1,
    criticalHazardEpisodeCount: 1,
    metrics: nominalReport.metrics,
    perturbations: [],
  };
  const worstScenario: RobustnessReport["worstScenario"] = {
    ...nominalSummary,
    id: "delay:truck-01:300",
    label: "Mixer 1 arrives 5 minutes late",
    nominal: false,
  };
  return {
    id: "robustness-1",
    proposalId: "proposal-1",
    occurredAt: "2026-08-26T05:12:00.000Z",
    createdBy: { id: "agent", name: "Agent", kind: "agent" },
    siteDigest: current.siteDigest,
    worldRevision: current.world.revision,
    planRevision: current.plan.revision,
    worldDigest: current.world.snapshotDigest,
    planDigest: current.plan.snapshotDigest,
    report: {
      status: "robustness_simulated",
      profile: "operational-v1",
      worldRevision: current.world.revision,
      planRevision: current.plan.revision,
      planId: current.plan.snapshot.id,
      nominalReport,
      nominalSummary,
      scenarios: [worstScenario],
      scenarioCount: 1,
      passedScenarioCount: 0,
      robust: false,
      worstScenario,
      worstCaseReport: nominalReport,
    },
    resultDigest: "d".repeat(64),
  };
}

describe("site domain transport adapter", () => {
  it("maps plural timing fields without accepting route geometry", () => {
    const mapped = mapCreateProposal({
      operation_id: "agent-op-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
      title: "Separated loop",
      reason: "Protect public access.",
      movements: [
        {
          truck_id: "truck-01",
          edge_ids: ["edge-a-enter", "edge-a-north"],
          scheduled_arrival_second: 180,
        },
      ],
      rationale: ["Use an existing route."],
      uncertainties: [],
    });

    expect(mapped.movements[0]).toEqual({
      truckId: "truck-01",
      edgeIds: ["edge-a-enter", "edge-a-north"],
      scheduledArrivalSecond: 180,
    });
  });

  it("maps only the exact server-owned robustness profile and proposal lineage", () => {
    expect(
      mapRunRobustness({
        operation_id: "robustness-op-0001",
        expected_world_revision: 12,
        expected_plan_revision: 5,
        proposal_id: "proposal-1",
        expected_proposal_revision: 5,
        profile: "operational-v1",
      }),
    ).toEqual({
      operationId: "robustness-op-0001",
      expectedWorldRevision: 12,
      expectedPlanRevision: 5,
      proposalId: "proposal-1",
      expectedProposalRevision: 5,
      profile: "operational-v1",
    });
  });

  it("maps human edits to deterministic locked world events with server actors and time", async () => {
    const command = await mapHumanWorldEvent(
      {
        operation_id: "human-op-0001",
        expected_world_revision: 12,
        expected_plan_revision: 5,
        edit: {
          kind: "keep_sidewalk_open",
          zone_id: "zone-public-sidewalk",
          reason: "Keep Riverside Avenue open to the public.",
        },
      },
      "superintendent-maya-chen",
      "2026-08-26T05:20:00.000Z",
    );

    expect(command.event).toMatchObject({
      expectedWorldRevision: 12,
      actorId: "superintendent-maya-chen",
      occurredAt: "2026-08-26T05:20:00.000Z",
      summary: "Keep Riverside Avenue open to the public.",
      changes: [
        {
          kind: "lock_zone_access",
          zoneId: "zone-public-sidewalk",
          access: "open",
          prohibitedFor: "vehicles",
        },
      ],
    });
    expect(command.event.id).toMatch(/^world-event-[a-f0-9]{64}$/);
    expect(command.event.changes[0]?.constraintId).toMatch(/^constraint-[a-f0-9]{64}$/);
    expect(command.expectedPlanRevision).toBe(5);
  });

  it("resolves field questions only through current server-owned page anchors", () => {
    const current = context();
    const base = {
      operation_id: "field-question-op-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
      question: "Will this gate be open for the outbound movement?",
      page_context: {
        selection: { id: "gate-b", kind: "untrusted-client-label" },
        timeline_second: 2_100,
        visible_layer: "proposal" as const,
      },
    };
    const mapped = mapAskFieldQuestion(current, {
      ...base,
      question_kind: "gate_availability",
      target_ref: "current_selection",
    });
    expect(mapped).toMatchObject({ ok: true, value: { targetId: "gate-b" } });

    const mismatch = mapAskFieldQuestion(current, {
      ...base,
      page_context: {
        selected_ground_region_id: "ground-soft-utility-cut",
        timeline_second: 2_100,
        visible_layer: "proposal",
      },
      question_kind: "gate_availability",
      target_ref: "selected_ground_region",
    });
    expect(mismatch).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });

    const focusedEvent = current.baselineRehearsal?.report.events[0];
    if (focusedEvent === undefined) throw new Error("Expected a baseline field-question anchor.");
    const focused = mapAskFieldQuestion(current, {
      ...base,
      page_context: {
        focused_conflict_id: focusedEvent.id,
        timeline_second: focusedEvent.startSecond,
        visible_layer: "baseline",
      },
      question_kind: "ground_condition",
      target_ref: "focused_conflict",
      question: "What ground condition applies at this focused hazard?",
    });
    expect(focused).toMatchObject({
      ok: true,
      value: { questionKind: "ground_condition", targetId: expect.stringMatching(/^ground-/) },
    });

    expect(
      mapAnswerFieldQuestion({
        operation_id: "field-answer-op-0001",
        expected_world_revision: 12,
        expected_plan_revision: 4,
        question_id: "field-question-1",
        answer: {
          kind: "ground_condition",
          condition: "firm",
          vehicle_access: "open",
          note: "Proof roll passed.",
        },
      }),
    ).toMatchObject({
      questionId: "field-question-1",
      answer: { kind: "ground_condition", condition: "firm", vehicleAccess: "open" },
    });
  });

  it("projects pending field truth in both visual context and bounded agent state", () => {
    const current = context();
    const question = {
      id: "field-question-1",
      kind: "gate_availability" as const,
      question: "Will Gate B be open?",
      targetId: "gate-b",
      targetName: "Riverside Avenue Gate B",
      position: { x: 105_000, z: 65_000 },
      allowedAnswers: { kind: "gate_availability" as const, states: ["open", "closed"] as const },
      askedAt: "2026-08-26T05:10:00.000Z",
      askedBy: { id: "agent", name: "Agent", kind: "agent" as const },
      worldRevision: 12,
      planRevision: 4,
      questionDigest: "f".repeat(64),
      status: "pending" as const,
    };
    const withQuestion: RoomContext = {
      ...current,
      fieldQuestions: [question],
      pendingFieldQuestion: question,
    };

    expect(projectFullSiteContext(withQuestion)).toMatchObject({
      field_questions: [{ id: "field-question-1", target_id: "gate-b", status: "pending" }],
      pending_field_question: { id: "field-question-1" },
    });
    const compact = projectCompactSiteState(withQuestion, []);
    expect(compact).toMatchObject({
      latest_field_question: { id: "field-question-1", target_id: "gate-b" },
    });
    expect(JSON.stringify(compact).length).toBeLessThanOrEqual(1_500);
  });

  it("projects current robustness evidence without returning the full scenario matrix", () => {
    const current = context();
    const robustness = robustnessArtifact(current);
    const report = robustness.report;
    const withRobustness: RoomContext = { ...current, currentRobustness: robustness };
    const compact = projectCompactRobustnessEvidence(robustness);

    expect(projectFullSiteContext(withRobustness)).toMatchObject({
      current_robustness: {
        id: "robustness-1",
        report: { profile: "operational-v1", scenario_count: report.scenarioCount },
      },
    });
    expect(compact).toMatchObject({
      id: "robustness-1",
      profile: "operational-v1",
      robust: report.robust,
      scenario_count: report.scenarioCount,
      passed_scenario_count: report.passedScenarioCount,
      worst_scenario: { id: report.worstScenario.id },
    });
    expect(compact).not.toHaveProperty("scenarios");
    expect(compact).not.toHaveProperty("worst_case_report");
    expect(JSON.stringify(compact).length).toBeLessThanOrEqual(1_000);
  });

  it("projects rich UI context and separately bounded agent context in snake_case", () => {
    const current = context();
    const full = projectFullSiteContext(current);
    expect(full.world_revision).toBe(12);
    expect(full.baseline_plan?.world_revision).toBe(12);
    expect(full.world.snapshot.pour_requirement.required_volume_cubic_yards).toBe(80);

    const compact = projectCompactSiteState(current, [
      "world",
      "routes",
      "plan",
      "constraints",
      "activity",
    ]);
    expect(JSON.stringify(compact).length).toBeLessThanOrEqual(1_500);
    expect(compact).toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 4,
    });
    expect(compact.omitted_sections).toBeDefined();
  });

  it("projects exact server-owned object geometry within one bounded read", () => {
    const current = context();
    const routes = projectCompactSiteState(current, ["routes"]);
    const objects = projectCompactSiteState(current, [], undefined, [
      "route-gate-a-baseline",
      "gate-a",
      "zone-public-sidewalk",
    ]);

    expect(JSON.stringify(routes).length).toBeLessThanOrEqual(1_500);
    expect(routes).toMatchObject({
      routes: expect.arrayContaining([
        expect.objectContaining({
          id: "route-gate-a-baseline",
          entry_gate_id: "gate-a",
          points_mm: expect.arrayContaining([
            [0, 15_000],
            [30_000, 15_000],
          ]),
        }),
      ]),
    });
    expect(JSON.stringify(objects).length).toBeLessThanOrEqual(1_500);
    expect(objects).toMatchObject({
      objects: {
        "route-gate-a-baseline": {
          kind: "route",
          points_mm: [
            { x: 0, z: 15_000 },
            { x: 30_000, z: 15_000 },
            { x: 50_000, z: 32_000 },
            { x: 70_000, z: 32_000 },
            { x: 70_000, z: 55_000 },
            { x: 60_000, z: 45_000 },
            { x: 50_000, z: 38_000 },
            { x: 30_000, z: 15_000 },
            { x: 0, z: 15_000 },
          ],
        },
        "gate-a": {
          kind: "gate",
          position_mm: { x: 0, z: 15_000 },
          width_mm: 7_000,
        },
        "zone-public-sidewalk": {
          kind: "zone",
          polygon_mm: [
            { x: 100_000, z: 0 },
            { x: 112_000, z: 0 },
            { x: 112_000, z: 85_000 },
            { x: 100_000, z: 85_000 },
          ],
        },
      },
    });
    expect(objects.omitted_object_ids).toBeUndefined();
  });

  it("resolves live page references into bounded directed graph neighborhoods", () => {
    const current = context();
    const pageContext = {
      selection: { id: "gate-a", kind: "gate" },
      selected_ground_region_id: "ground-west-hardstanding",
      timeline_second: 1_800,
      visible_layer: "live" as const,
    };
    const graph = projectMovementGraph(current, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "current_selection",
      max_hops: 2,
      page_context: pageContext,
    });

    expect(graph).toMatchObject({
      ok: true,
      status: "movement_graph_ready",
      anchor_node_ids: ["node-gate-a"],
      edges: expect.arrayContaining([
        expect.objectContaining({
          id: "edge-a-enter",
          from_node_id: "node-gate-a",
          to_node_id: "node-a-entry",
          width_mm: 7_000,
          nominal_speed_mm_per_second: 500,
          available: true,
          blocked_reasons: [],
        }),
        expect.objectContaining({ id: "edge-a-north" }),
      ]),
      omitted_edge_ids: ["edge-a-exit"],
      frontier_node_ids: expect.arrayContaining(["node-a-entry", "node-a-north"]),
      truncated: true,
      page_context: {
        selection: { id: "gate-a", kind: "gate", recognized: true },
      },
    });
    expect(JSON.stringify(graph).length).toBeLessThanOrEqual(1_500);

    const entryApron = projectMovementGraph(current, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "current_selection",
      node_id: "node-a-entry",
      max_hops: 1,
      page_context: pageContext,
    });
    expect(entryApron).toMatchObject({
      ok: true,
      edges: expect.arrayContaining([
        expect.objectContaining({ id: "edge-a-north" }),
        expect.objectContaining({
          id: "edge-a-exit",
          from_node_id: "node-a-entry",
          to_node_id: "node-gate-a",
        }),
      ]),
    });
    expect(JSON.stringify(entryApron).length).toBeLessThanOrEqual(1_500);

    const broadEntryRead = projectMovementGraph(current, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "entry_gates",
      max_hops: 3,
    });
    expect(broadEntryRead).toMatchObject({
      ok: true,
      truncated: true,
      frontier_node_ids: expect.arrayContaining([expect.any(String)]),
    });
    expect((broadEntryRead.frontier_node_ids as readonly string[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(broadEntryRead).length).toBeLessThanOrEqual(1_500);

    for (const node of current.world.snapshot.movementGraph.nodes) {
      for (const maxHops of [1, 2, 3] as const) {
        const page = projectMovementGraph(current, {
          expected_world_revision: 12,
          expected_plan_revision: 4,
          anchor: "current_selection",
          node_id: node.id,
          max_hops: maxHops,
        });
        expect(page).toMatchObject({ ok: true, status: "movement_graph_ready" });
        expect(JSON.stringify(page).length).toBeLessThanOrEqual(1_500);
        if (page.truncated === true) {
          expect((page.frontier_node_ids as readonly string[]).length).toBeGreaterThan(0);
        }
      }
    }

    const episodeId = groupHazardEpisodes(current.baselineRehearsal?.report.events ?? [])[0]?.id;
    expect(episodeId).toBeDefined();
    const focused = projectMovementGraph(current, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "focused_conflict",
      page_context: {
        focused_conflict_id: episodeId as string,
        timeline_second: 2_400,
        visible_layer: "baseline",
      },
    });
    expect(focused).toMatchObject({
      ok: true,
      page_context: { focused_conflict: { id: episodeId, recognized: true } },
    });

    const unresolved = projectMovementGraph(current, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "current_selection",
      page_context: {
        selection: { id: "made-up-object", kind: "gate" },
        timeline_second: 0,
        visible_layer: "live",
      },
    });
    expect(unresolved).toMatchObject({ ok: false, error_code: "page_anchor_unresolved" });
  });

  it("exposes current edge width, speed, availability, and server-derived block reasons", () => {
    const current = context();
    const closed: RoomContext = {
      ...current,
      world: {
        ...current.world,
        snapshot: {
          ...current.world.snapshot,
          gates: current.world.snapshot.gates.map((gate) =>
            gate.id === "gate-b" ? { ...gate, state: "closed" } : gate,
          ),
        },
      },
    };
    const graph = projectMovementGraph(closed, {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      anchor: "entry_gates",
      node_id: "node-gate-b",
      max_hops: 1,
    });

    expect(graph).toMatchObject({
      ok: true,
      edges: [
        expect.objectContaining({
          id: "edge-b-enter-north",
          width_mm: 6_000,
          nominal_speed_mm_per_second: 500,
          available: false,
          blocked_reasons: [expect.objectContaining({ code: "closed_gate", subject_id: "gate-b" })],
        }),
      ],
      rules: { required_truck_width_mm: 3_000 },
    });
  });

  it("keeps mixed exact and unknown object projections within the tool budget", () => {
    const longUnknownIds = Array.from(
      { length: 11 },
      (_, index) => `unknown-${index}-${"x".repeat(68)}`,
    );
    const focused = projectCompactSiteState(context(), [], undefined, [
      "route-gate-a-baseline",
      ...longUnknownIds,
    ]);

    expect(JSON.stringify(focused).length).toBeLessThanOrEqual(1_500);
    expect(focused).not.toHaveProperty("world");
    expect(focused).toMatchObject({
      objects: expect.any(Object),
      unknown_object_ids: longUnknownIds,
    });
  });

  it("falls back to the baseline rehearsal and exposes calculated candidate deltas", () => {
    const current = context();
    const baseline = projectCompactSiteState(current, ["rehearsals"]);
    const candidate = projectCompactSiteState(withGateBCandidate(current), ["rehearsals"]);

    expect(baseline).toMatchObject({
      rehearsals: {
        id: "rehearsal-baseline",
        proposal_id: null,
        metrics: {
          conflicts: 264,
          queue_seconds: 5_712,
          delivered_cubic_yards: 80,
        },
      },
    });
    expect(candidate).toMatchObject({
      rehearsals: {
        id: "rehearsal-gate-b",
        metrics: { conflicts: 7, critical_conflicts: 0, vehicle_overlap_events: 0 },
        vs_baseline: {
          conflicts: -257,
          critical_conflicts: -235,
          queue_seconds: -5_712,
          vehicle_overlap_events: -16,
        },
      },
    });
    expect(JSON.stringify(baseline).length).toBeLessThanOrEqual(1_500);
    expect(JSON.stringify(candidate).length).toBeLessThanOrEqual(1_500);
  });

  it("projects trusted focus metadata without exceeding the WebMCP budget", () => {
    const result = projectCompactMutation({
      operationId: "agent-op-0002",
      status: "rehearsal_ready",
      summary: "Candidate rehearsal completed with no blocking conflicts.",
      context: context(),
      rehearsalId: "rehearsal-2",
      affectedIds: ["route-gate-a-separated", "gate-a"],
      focus: { targetId: "event-worker-clearance", pointMm: { x: 42_000, z: 38_000 } },
    });
    expect(result.focus).toEqual({
      target_id: "event-worker-clearance",
      point_mm: { x: 42_000, z: 38_000 },
    });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1_500);
  });

  it("rejects unsupported non-JSON projection values", () => {
    expect(() => toSiteWireValue(Symbol("not-json"))).toThrow(TypeError);
  });

  it("never returns camera focus for an unvalidated rehearsal event", () => {
    const result = projectFocusRehearsalEvent(context(), {
      expected_world_revision: 12,
      expected_plan_revision: 4,
      rehearsal_id: "rehearsal-does-not-exist",
      event_id: "event-untrusted",
    });
    expect(result).toMatchObject({
      ok: false,
      status: "rejected",
      error_code: "rehearsal_not_found",
    });
    expect(result.focus).toBeUndefined();
  });
});
