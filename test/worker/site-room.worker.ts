import { env } from "cloudflare:workers";
import { evictDurableObject, reset, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../../src/webmcp/site-contracts.js";

const origin = "http://example.com";

afterEach(async () => {
  await reset();
});

function request(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(`${origin}${path}`, init);
}

function post(roomId: string, route: string, body: object, requestOrigin = origin) {
  return request(`/api/site-rooms/${roomId}/${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: requestOrigin,
    },
    body: JSON.stringify(body),
  });
}

async function fullContext(roomId: string) {
  const response = await request(`/api/site-rooms/${roomId}/context/full`);
  expect(response.status).toBe(200);
  return response.json<{
    readonly ok: true;
    readonly context: {
      readonly world_revision: number;
      readonly plan_revision: number;
      readonly world: {
        readonly snapshot: {
          readonly name: string;
          readonly locked_constraints: readonly unknown[];
        };
      };
      readonly baseline_rehearsal: {
        readonly id: string;
        readonly report: {
          readonly events: readonly { readonly id: string }[];
          readonly metrics: {
            readonly required_concrete_volume_cubic_yards: number;
            readonly delivered_concrete_volume_cubic_yards: number;
          };
        };
      };
      readonly latest_reversible_change?: {
        readonly activity_id: string;
      };
      readonly latest_briefing?: {
        readonly id: string;
      };
    };
  }>();
}

function gateBClosure(operationId: string, worldRevision = 12, planRevision = 4) {
  return {
    operation_id: operationId,
    expected_world_revision: worldRevision,
    expected_plan_revision: planRevision,
    edit: {
      kind: "set_gate_state",
      gate_id: "gate-b",
      state: "closed",
      reason: "Keep Gate B closed while the public frontage remains active.",
    },
  };
}

const gateBArrivals = [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328] as const;

function proposalMovements(routeId: string) {
  return gateBArrivals.map((scheduledArrivalSecond, index) => ({
    truck_id: `truck-0${index + 1}`,
    route_id: routeId,
    scheduled_arrival_second: scheduledArrivalSecond,
  }));
}

function gateBProposal(operationId: string) {
  return {
    operation_id: operationId,
    expected_world_revision: 12,
    expected_plan_revision: 4,
    title: "Gate B north-perimeter sequence",
    reason: "Separate mixers from workers and protected access.",
    movements: proposalMovements("route-gate-b-north-loop"),
    rationale: [
      "Use the server-owned north loop.",
      "Keep the emergency lane clear.",
      "Use a forward-only circulation pattern.",
    ],
    uncertainties: [
      {
        target_id: "gate-b",
        summary: "Gate B availability must be confirmed by the superintendent.",
        confidence: "medium",
      },
    ],
  };
}

function recoveredChanges() {
  return gateBArrivals.flatMap((scheduledArrivalSecond, index) => {
    const truckId = `truck-0${index + 1}`;
    return [
      {
        kind: "reroute_truck",
        truck_id: truckId,
        route_id: "route-gate-a-recovered-loop",
      },
      {
        kind: "reschedule_truck",
        truck_id: truckId,
        scheduled_arrival_second: scheduledArrivalSecond,
      },
    ];
  });
}

async function storedStateJson(roomId: string): Promise<string> {
  return runInDurableObject(env.SITE_ROOMS.getByName(roomId), (instance, state) => {
    void instance;
    return state.storage.sql
      .exec<{ readonly [key: string]: SqlStorageValue; readonly state_json: string }>(
        "SELECT state_json FROM site_room_state WHERE singleton = 1",
      )
      .one().state_json;
  });
}

describe("Riverside site room worker", () => {
  it("lazily persists the canonical Riverside world and opening rehearsal", async () => {
    const room = await fullContext("riverside-seed");
    expect(room).toMatchObject({
      ok: true,
      context: {
        world_revision: 12,
        plan_revision: 4,
        world: {
          snapshot: {
            name: "Riverside Medical Center — East Wing Concrete Pour",
            locked_constraints: [],
          },
        },
        baseline_rehearsal: {
          id: "rehearsal-1",
          report: {
            metrics: {
              required_concrete_volume_cubic_yards: 80,
              delivered_concrete_volume_cubic_yards: 80,
            },
          },
        },
      },
    });

    const compact = await request("/api/site-rooms/riverside-seed/context?include=rehearsals");
    expect(compact.status).toBe(200);
    const body = await compact.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 4,
      rehearsals: { id: "rehearsal-1" },
    });
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);
  });

  it("reads bounded exact geometry through repeated singular object_id query fields", async () => {
    const response = await request(
      "/api/site-rooms/geometry-read/context?object_id=gate-b&object_id=route-gate-a-recovered-loop",
    );
    expect(response.status).toBe(200);
    const body = await response.json<Record<string, unknown>>();

    expect(JSON.stringify(body).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);
    expect(body).not.toHaveProperty("world");
    expect(body).toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 4,
      objects: {
        "gate-b": {
          kind: "gate",
          state: "open",
          position_mm: { x: 105_000, z: 65_000 },
          width_mm: 6_000,
        },
        "route-gate-a-recovered-loop": {
          kind: "route",
          entry_gate_id: "gate-a",
          points_mm: expect.arrayContaining([
            { x: 0, z: 15_000 },
            { x: 56_000, z: 45_000 },
          ]),
        },
      },
    });

    const duplicate = await request(
      "/api/site-rooms/geometry-read/context?object_id=gate-b&object_id=gate-b",
    );
    expect(duplicate.status).toBe(400);
    await expect(duplicate.json()).resolves.toMatchObject({
      ok: false,
      error_code: "validation_failed",
    });
  });

  it("returns hardened same-origin API responses without enabling CORS", async () => {
    const response = await request("/api/site-rooms/security/context");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(response.headers.get("Permissions-Policy")).toBe("tools=(self)");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);

    const absentOrigin = await request("/api/site-rooms/security/human/world-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(gateBClosure("security-no-origin-0001")),
    });
    expect(absentOrigin.status).toBe(403);

    const crossOrigin = await post(
      "security",
      "human/world-events",
      gateBClosure("security-cross-origin-0001"),
      "https://attacker.example",
    );
    expect(crossOrigin.status).toBe(403);
    await expect(fullContext("security")).resolves.toMatchObject({
      context: { world_revision: 12 },
    });

    const missingAgentApprovalRoute = await post("security", "approvals", {
      operation_id: "agent-approval-route-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
    });
    expect(missingAgentApprovalRoute.status).toBe(404);
  });

  it("commits physical state and its exact idempotent response atomically", async () => {
    const roomId = "world-idempotency";
    await fullContext(roomId);
    const input = gateBClosure("human-gate-b-0001");
    const first = await post(roomId, "human/world-events", input);
    expect(first.status).toBe(200);
    const firstBody = await first.json<Record<string, unknown>>();
    expect(firstBody).toMatchObject({
      ok: true,
      status: "world_changed",
      operation_id: "human-gate-b-0001",
      world_revision: 13,
      plan_revision: 4,
      proposal_fresh: false,
    });

    const replay = await post(roomId, "human/world-events", input);
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual(firstBody);

    const conflict = await post(roomId, "human/world-events", {
      ...input,
      edit: { ...input.edit, state: "open" },
    });
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      ok: false,
      error_code: "idempotency_conflict",
    });

    const stub = env.SITE_ROOMS.getByName(roomId);
    await runInDurableObject(stub, (instance, state) => {
      void instance;
      const persisted = state.storage.sql
        .exec<{ readonly [key: string]: SqlStorageValue; readonly state_json: string }>(
          "SELECT state_json FROM site_room_state WHERE singleton = 1",
        )
        .one();
      const operation = state.storage.sql
        .exec<{ readonly [key: string]: SqlStorageValue; readonly response_json: string }>(
          "SELECT response_json FROM site_room_operations WHERE operation_id = ?",
          "human-gate-b-0001",
        )
        .one();
      expect(JSON.parse(persisted.state_json)).toMatchObject({
        worldHistory: [{ revision: 12 }, { revision: 13 }],
      });
      expect(JSON.parse(operation.response_json)).toEqual(firstBody);
    });
  });

  it("hydrates the append-only world after Durable Object eviction", async () => {
    const roomId = "eviction-room";
    const changed = await post(roomId, "human/world-events", gateBClosure("human-eviction-0001"));
    expect(changed.status).toBe(200);
    await evictDurableObject(env.SITE_ROOMS.getByName(roomId));
    const context = await fullContext(roomId);
    expect(context).toMatchObject({
      context: {
        world_revision: 13,
        plan_revision: 4,
        world: { snapshot: { locked_constraints: [{ kind: "gate_state" }] } },
      },
    });
  });

  it("resets to a fresh canonical room only from the exact live revisions", async () => {
    const roomId = "reset-room";
    await post(roomId, "human/world-events", gateBClosure("human-reset-setup-0001"));

    const stale = await post(roomId, "human/reset", {
      operation_id: "human-reset-stale-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      ok: false,
      status: "stale",
      error_code: "revision_conflict",
      world_revision: 13,
    });

    const resetResponse = await post(roomId, "human/reset", {
      operation_id: "human-reset-live-0001",
      expected_world_revision: 13,
      expected_plan_revision: 4,
    });
    expect(resetResponse.status).toBe(200);
    await expect(resetResponse.json()).resolves.toMatchObject({
      ok: true,
      status: "room_reset",
      world_revision: 12,
      plan_revision: 4,
      rehearsal_id: "rehearsal-1",
    });
    await expect(fullContext(roomId)).resolves.toMatchObject({
      context: {
        world_revision: 12,
        plan_revision: 4,
        world: { snapshot: { locked_constraints: [] } },
      },
    });
  });

  it("broadcasts only the committed W/P head over a hibernatable stream", async () => {
    const stream = await request("/api/site-rooms/stream-room/stream", {
      headers: { Origin: origin, Upgrade: "websocket" },
    });
    expect(stream.status).toBe(101);
    const webSocket = stream.webSocket;
    if (webSocket === null) throw new Error("Expected a WebSocket upgrade response.");
    webSocket.accept();
    const message = new Promise<string>((resolve) => {
      webSocket.addEventListener("message", (event) => resolve(String(event.data)), {
        once: true,
      });
    });

    const changed = await post(
      "stream-room",
      "human/world-events",
      gateBClosure("human-stream-0001"),
    );
    expect(changed.status).toBe(200);
    await expect(message).resolves.toBe(
      JSON.stringify({
        type: "room_changed",
        world_revision: 13,
        plan_revision: 4,
        operation_id: "human-stream-0001",
      }),
    );
    const closed = new Promise<void>((resolve) => {
      webSocket.addEventListener("close", () => resolve(), { once: true });
    });
    webSocket.close(1000, "test complete");
    await closed;
  });

  it("validates focus without persistence and lets the agent compensate only its own latest proposal", async () => {
    const roomId = "agent-focus-undo";
    const opening = await fullContext(roomId);
    const event = opening.context.baseline_rehearsal.report.events[0];
    if (event === undefined) throw new Error("Opening rehearsal requires a calculated event.");
    const beforeFocus = await storedStateJson(roomId);
    const focus = await request(
      `/api/site-rooms/${roomId}/rehearsals/events/focus?expected_world_revision=12&expected_plan_revision=4&rehearsal_id=rehearsal-1&event_id=${encodeURIComponent(event.id)}`,
    );
    expect(focus.status).toBe(200);
    const focusBody = await focus.json<Record<string, unknown>>();
    expect(focusBody).toMatchObject({
      ok: true,
      status: "event_ready",
      rehearsal_id: "rehearsal-1",
      event_id: event.id,
      focus: { target_id: event.id, point_mm: { x: expect.any(Number), z: expect.any(Number) } },
    });
    expect(JSON.stringify(focusBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);
    expect(await storedStateJson(roomId)).toBe(beforeFocus);

    const created = await post(roomId, "proposals/create", gateBProposal("agent-undo-create-0001"));
    expect(created.status).toBe(200);
    const createdBody = await created.json<{ readonly proposal_id: string }>();
    const current = await fullContext(roomId);
    const reversible = current.context.latest_reversible_change;
    if (reversible === undefined)
      throw new Error("Expected an agent-authored reversible proposal.");
    const undone = await post(roomId, "proposals/undo", {
      operation_id: "agent-undo-own-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      target_change_id: reversible.activity_id,
      reason: "Withdraw the unreviewed ghost proposal.",
    });
    expect(undone.status).toBe(200);
    const undoneBody = await undone.json<Record<string, unknown>>();
    expect(undoneBody).toMatchObject({
      ok: true,
      status: "agent_change_undone",
      world_revision: 12,
      plan_revision: 6,
      approved: false,
    });
    expect(JSON.stringify(undoneBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);
  });

  it("rejects a stale ghost without changing decision state, then recovers through approval, briefing, and exact undo", async () => {
    const roomId = "golden-path";
    const created = await post(roomId, "proposals/create", gateBProposal("agent-create-0001"));
    expect(created.status).toBe(200);
    const createdBody = await created.json<{
      readonly proposal_id: string;
      readonly proposal_revision: number;
    }>();
    expect(createdBody).toMatchObject({
      ok: true,
      status: "proposal_created",
      world_revision: 12,
      plan_revision: 5,
      proposal_revision: 5,
    });
    expect(JSON.stringify(createdBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);

    const firstRehearsal = await post(roomId, "rehearsals/run", {
      operation_id: "agent-rehearse-first-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: 5,
    });
    expect(firstRehearsal.status).toBe(200);
    const firstRehearsalBody = await firstRehearsal.json<Record<string, unknown>>();
    expect(firstRehearsalBody).toMatchObject({
      ok: true,
      status: "rehearsal_ready",
      metrics: {
        critical_conflicts: expect.any(Number),
        blocking_conflicts: expect.any(Number),
        blockage_seconds: expect.any(Number),
        reversing: 0,
        queue_seconds: expect.any(Number),
        vehicle_overlap_events: expect.any(Number),
        completed_trucks: 8,
        delivered_cubic_yards: 80,
      },
    });
    expect(JSON.stringify(firstRehearsalBody).length).toBeLessThanOrEqual(
      SITE_TOOL_OUTPUT_BUDGET_CHARS,
    );

    const worldChange = await post(
      roomId,
      "human/world-events",
      gateBClosure("human-gate-b-golden-0001", 12, 5),
    );
    expect(worldChange.status).toBe(200);
    await expect(worldChange.json()).resolves.toMatchObject({
      ok: true,
      status: "world_changed",
      world_revision: 13,
      plan_revision: 5,
      proposal_fresh: false,
    });

    const beforeStale = await storedStateJson(roomId);
    const stale = await post(roomId, "rehearsals/run", {
      operation_id: "agent-rehearse-stale-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: 5,
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      ok: false,
      status: "stale",
      error_code: "plan_stale",
      world_revision: 13,
      plan_revision: 5,
      proposal_fresh: false,
    });
    expect(await storedStateJson(roomId)).toBe(beforeStale);

    const revised = await post(roomId, "proposals/revise", {
      operation_id: "agent-revise-recovered-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: 5,
      reason: "Gate B is locked closed; recover through the Gate A protected loop.",
      changes: recoveredChanges(),
    });
    expect(revised.status).toBe(200);
    const revisedBody = await revised.json<{
      readonly proposal_id: string;
      readonly proposal_revision: number;
    }>();
    expect(revisedBody).toMatchObject({
      ok: true,
      status: "proposal_revised",
      world_revision: 13,
      plan_revision: 6,
      proposal_revision: 6,
      proposal_fresh: true,
    });

    const recovered = await post(roomId, "rehearsals/run", {
      operation_id: "agent-rehearse-recovered-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      target: "candidate",
      proposal_id: revisedBody.proposal_id,
      expected_proposal_revision: 6,
    });
    expect(recovered.status).toBe(200);
    const recoveredBody = await recovered.json<{
      readonly rehearsal_id: string;
      readonly metrics: {
        readonly critical_conflicts: number;
        readonly blocking_conflicts: number;
        readonly blockage_seconds: number;
        readonly reversing: number;
        readonly queue_seconds: number;
        readonly worker_proximity_events: number;
        readonly crane_violations: number;
        readonly vehicle_overlap_events: number;
        readonly completed_trucks: number;
        readonly delivered_cubic_yards: number;
      };
      readonly baseline_delta: Record<string, number>;
    }>();
    expect(recoveredBody.metrics).toEqual(
      expect.objectContaining({
        critical_conflicts: 0,
        blocking_conflicts: 0,
        blockage_seconds: 0,
        reversing: 0,
        queue_seconds: 0,
        worker_proximity_events: 0,
        crane_violations: 0,
        vehicle_overlap_events: 0,
        completed_trucks: 8,
        delivered_cubic_yards: 80,
      }),
    );
    expect(recoveredBody.baseline_delta).toEqual(
      expect.objectContaining({
        blocking_conflicts: expect.any(Number),
        blockage_seconds: expect.any(Number),
        queue_seconds: expect.any(Number),
      }),
    );
    expect(JSON.stringify(recoveredBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);

    const review = await post(roomId, "reviews/request", {
      operation_id: "agent-review-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      proposal_id: revisedBody.proposal_id,
      expected_proposal_revision: 6,
      rehearsal_id: recoveredBody.rehearsal_id,
      note: "Recovered plan is ready for superintendent review.",
    });
    expect(review.status).toBe(200);
    const reviewBody = await review.json<{ readonly review_request_id: string }>();
    expect(reviewBody).toMatchObject({
      ok: true,
      status: "review_requested",
      world_revision: 13,
      plan_revision: 6,
    });

    const approved = await post(roomId, "human/approvals", {
      operation_id: "human-approve-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      request_id: reviewBody.review_request_id,
      note: "Approved for the pre-task briefing.",
    });
    expect(approved.status).toBe(200);
    const approvedBody = await approved.json<{
      readonly approval_id: string;
      readonly briefing_id: string;
    }>();
    expect(approvedBody).toMatchObject({
      ok: true,
      status: "plan_approved",
      approved: true,
      world_revision: 13,
      plan_revision: 6,
      approval_id: expect.any(String),
      briefing_id: expect.any(String),
    });
    const approvedContext = await fullContext(roomId);
    expect(approvedContext.context.latest_briefing?.id).toBe(approvedBody.briefing_id);
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), (instance, state) => {
      void instance;
      const stored = state.storage.sql
        .exec<{ readonly [key: string]: SqlStorageValue; readonly state_json: string }>(
          "SELECT state_json FROM site_room_state WHERE singleton = 1",
        )
        .one();
      const roomState = JSON.parse(stored.state_json) as {
        readonly approvals: readonly {
          readonly approvedBy: { readonly id: string; readonly kind: string };
        }[];
      };
      expect(roomState.approvals.at(-1)?.approvedBy).toEqual({
        id: "superintendent-maya-chen",
        name: "Maya Chen",
        kind: "human",
      });
    });

    const briefing = await request(
      `/api/site-rooms/${roomId}/briefing?expected_world_revision=13&expected_plan_revision=6&format=structured`,
    );
    expect(briefing.status).toBe(200);
    const briefingBody = await briefing.json<Record<string, unknown>>();
    expect(briefingBody).toMatchObject({
      ok: true,
      status: "briefing_ready",
      briefing_id: approvedBody.briefing_id,
      approval_id: approvedBody.approval_id,
    });
    expect(JSON.stringify(briefingBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);

    const reversible = approvedContext.context.latest_reversible_change;
    if (reversible === undefined) throw new Error("Expected a reversible proposal revision.");
    const undone = await post(roomId, "human/undo", {
      operation_id: "human-undo-approved-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      target_activity_id: reversible.activity_id,
      reason: "Restore the prior candidate while preserving the complete decision history.",
    });
    expect(undone.status).toBe(200);
    await expect(undone.json()).resolves.toMatchObject({
      ok: true,
      status: "change_undone",
      world_revision: 13,
      plan_revision: 7,
      approved: false,
    });
    const afterUndo = await fullContext(roomId);
    expect(afterUndo.context.latest_briefing).toBeUndefined();
  }, 20_000);
});
