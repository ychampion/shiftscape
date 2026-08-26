import { describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room/contracts.js";
import { createRiversideScenario } from "../src/site/riverside.js";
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
  return {
    siteDigest: "s".repeat(64),
    world,
    plan,
    baselinePlan: plan,
    lockedConstraintCount: 0,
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
          route_id: "route-gate-a-separated",
          scheduled_arrival_second: 180,
          service_dwell_seconds: 480,
        },
      ],
      rationale: ["Use an existing route."],
      uncertainties: [],
    });

    expect(mapped.movements[0]).toEqual({
      truckId: "truck-01",
      routeId: "route-gate-a-separated",
      scheduledArrivalSecond: 180,
      serviceDwellSeconds: 480,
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
