import { describe, expect, it } from "vitest";

import type { RehearsalArtifact, RoomContext } from "../src/room/contracts.js";
import { createRiversideScenario, riversideGateBProposal } from "../src/site/riverside.js";
import { runSimulation } from "../src/spatial/simulation.js";
import {
  mapCreateProposal,
  mapHumanWorldEvent,
  projectCompactMutation,
  projectCompactSiteState,
  projectFocusRehearsalEvent,
  projectFullSiteContext,
  toSiteWireValue,
} from "./site-domain-adapter.js";

const actor = { id: "system", name: "Shiftscape", kind: "system" } as const;

function context(): RoomContext {
  const scenario = createRiversideScenario();
  const world = {
    revision: scenario.initialWorld.revision,
    snapshot: scenario.initialWorld,
    snapshotDigest: "w".repeat(64),
    createdAt: "2026-08-26T05:00:00.000Z",
    createdBy: actor,
    reason: "Seed Riverside.",
  };
  const plan = {
    revision: scenario.baselinePlan.revision,
    worldRevision: scenario.initialWorld.revision,
    snapshot: scenario.baselinePlan,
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
    worldRevision: scenario.initialWorld.revision,
    planRevision: scenario.baselinePlan.revision,
    worldDigest: world.snapshotDigest,
    planDigest: plan.snapshotDigest,
    report: runSimulation(scenario.initialWorld, scenario.baselinePlan),
    resultDigest: "r".repeat(64),
  };
  return {
    siteDigest: "s".repeat(64),
    world,
    plan,
    baselinePlan: plan,
    baselineRehearsal,
    latestRehearsal: baselineRehearsal,
    lockedConstraintCount: 0,
  };
}

function withGateBCandidate(current: RoomContext): RoomContext {
  const scenario = createRiversideScenario();
  const candidate: RehearsalArtifact = {
    id: "rehearsal-gate-b",
    proposalId: riversideGateBProposal.id,
    occurredAt: "2026-08-26T05:02:00.000Z",
    createdBy: actor,
    siteDigest: current.siteDigest,
    worldRevision: scenario.initialWorld.revision,
    planRevision: riversideGateBProposal.plan.revision,
    worldDigest: current.world.snapshotDigest,
    planDigest: "c".repeat(64),
    report: runSimulation(scenario.initialWorld, riversideGateBProposal.plan),
    resultDigest: "q".repeat(64),
  };
  return { ...current, candidateRehearsal: candidate, latestRehearsal: candidate };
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
          route_id: "route-gate-a-separated",
          scheduled_arrival_second: 180,
        },
      ],
      rationale: ["Use an existing route."],
      uncertainties: [],
    });

    expect(mapped.movements[0]).toEqual({
      truckId: "truck-01",
      routeId: "route-gate-a-separated",
      scheduledArrivalSecond: 180,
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

  it("keeps mixed exact and unknown object projections within the tool budget", () => {
    const longUnknownIds = Array.from(
      { length: 11 },
      (_, index) => `unknown-${index}-${"x".repeat(68)}`,
    );
    const focused = projectCompactSiteState(context(), [], undefined, [
      "route-gate-a-recovered-loop",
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
