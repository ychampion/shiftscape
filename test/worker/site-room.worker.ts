import { env } from "cloudflare:workers";
import { evictDurableObject, reset, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../../src/webmcp/site-contracts.js";
import { SiteRoomEngine } from "../../src/room/engine.js";
import { sha256Hex } from "../../src/room/immutability.js";
import {
  createRiversideWorld,
  riversideBaselinePlan,
  riversideRecoveredProposal,
} from "../../src/site/index.js";
import worker from "../../worker/index.js";
import {
  MAX_AGENT_SITE_ROOM_OPERATIONS,
  MAX_AGENT_SITE_ROOM_PROPOSALS,
  MAX_AGENT_SITE_ROOM_ROBUSTNESS_ARTIFACTS,
  MAX_AGENT_SITE_ROOM_STREAMS,
  MAX_REJECTED_SITE_ROOM_OPERATIONS,
  MAX_SITE_ROOM_ROBUSTNESS_ARTIFACTS,
  MAX_SITE_ROOM_STREAMS,
  SiteRoom,
  riversideRoomAuthorityPolicy,
  siteRoomStateExceedsCapacity,
  siteRoomStateExceedsMutationCapacity,
  siteRoomStreamCapacityReached,
} from "../../worker/site-room.js";

const origin = "http://example.com";
const humanCapability = "a".repeat(64);
const claimedRooms = new Set<string>();

afterEach(async () => {
  vi.unstubAllGlobals();
  claimedRooms.clear();
  await reset();
});

function request(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(`${origin}${path}`, init);
}

async function claimRoom(roomId: string): Promise<void> {
  if (claimedRooms.has(roomId)) return;
  const response = await request(`/api/site-rooms/${roomId}/human/claim`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "X-Shiftscape-Human-Capability": humanCapability,
    },
    body: "{}",
  });
  expect(response.status).toBe(200);
  claimedRooms.add(roomId);
}

async function post(roomId: string, route: string, body: object, requestOrigin = origin) {
  if (route !== "human/claim") await claimRoom(roomId);
  return request(`/api/site-rooms/${roomId}/${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: requestOrigin,
      ...(route.startsWith("human/") ? { "X-Shiftscape-Human-Capability": humanCapability } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function fullContext(roomId: string) {
  await claimRoom(roomId);
  const response = await request(`/api/site-rooms/${roomId}/context/full`, {
    headers: { "X-Shiftscape-Human-Capability": humanCapability },
  });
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
          readonly routes: readonly { readonly id: string }[];
          readonly gates: readonly { readonly id: string; readonly state: string }[];
          readonly movement_graph: {
            readonly ground_regions: readonly {
              readonly id: string;
              readonly condition: string;
              readonly vehicle_access: string;
            }[];
          };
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
      readonly active_proposal?: {
        readonly proposal: {
          readonly title: string;
          readonly plan: {
            readonly title: string;
            readonly composed_routes: readonly {
              readonly id: string;
              readonly edge_ids: readonly string[];
            }[];
            readonly movements: readonly { readonly route_id: string }[];
          };
        };
      };
      readonly proposal_freshness?: { readonly fresh: boolean };
      readonly current_robustness?: {
        readonly id: string;
        readonly proposal_id: string;
        readonly report: {
          readonly profile: "operational-v1";
          readonly robust: boolean;
          readonly scenario_count: number;
          readonly passed_scenario_count: number;
          readonly worst_scenario: {
            readonly id: string;
            readonly passed: boolean;
            readonly failure_codes: readonly string[];
          };
        };
      };
      readonly field_questions: readonly {
        readonly id: string;
        readonly kind: "ground_condition" | "gate_availability";
        readonly target_id: string;
        readonly status: "pending" | "answered";
        readonly answer?: {
          readonly world_revision: number;
          readonly value: { readonly kind: string };
        };
      }[];
      readonly pending_field_question?: {
        readonly id: string;
        readonly target_id: string;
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

const openingHybridEdges = [
  "edge-a-enter",
  "edge-a-north",
  "edge-a-upper-east",
  "edge-a-drop",
  "edge-a-service-in",
  "edge-b-service-out",
  "edge-b-return-north",
  "edge-b-return-east",
  "edge-b-exit",
] as const;

const recoveredGateAEdges = [
  "edge-a-enter",
  "edge-a-north",
  "edge-a-upper-east",
  "edge-a-drop",
  "edge-a-service-in",
  "edge-a-service-out",
  "edge-a-west",
  "edge-a-return-south",
  "edge-a-exit",
] as const;

function proposalMovements(edgeIds: readonly string[]) {
  return gateBArrivals.map((scheduledArrivalSecond, index) => ({
    truck_id: `truck-0${index + 1}`,
    edge_ids: edgeIds,
    scheduled_arrival_second: scheduledArrivalSecond,
  }));
}

function gateBProposal(operationId: string) {
  return {
    operation_id: operationId,
    expected_world_revision: 12,
    expected_plan_revision: 4,
    title: "Gate A entry to Gate B exit sequence",
    reason: "Separate mixers from workers and protected access.",
    movements: proposalMovements(openingHybridEdges),
    rationale: [
      "Compose a new Gate A entry and Gate B exit circulation from directed graph edges.",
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
        edge_ids: recoveredGateAEdges,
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

async function trustedStateCheckpoint(stateJson: string): Promise<string> {
  return sha256Hex({
    kind: "shiftscape-site-room-state-checkpoint-v1",
    stateJson,
  });
}

async function saturatedAgentHistory() {
  const created = await SiteRoomEngine.create({
    authorityPolicy: riversideRoomAuthorityPolicy,
    actorId: "room-system",
    occurredAt: "2026-08-26T08:00:00.000Z",
    world: createRiversideWorld(),
    plan: riversideBaselinePlan,
  });
  if (!created.ok) throw new Error(`Could not create capacity fixture: ${created.error.code}`);
  const engine = created.value;
  for (let index = 0; index < MAX_AGENT_SITE_ROOM_PROPOSALS; index += 1) {
    const command = {
      actorId: "codex-planning-agent",
      expectedWorldRevision: 12,
      expectedPlanRevision: 4 + index,
      occurredAt: new Date(Date.UTC(2026, 7, 26, 8, 1, index)).toISOString(),
      proposalId: `capacity-proposal-${String(index + 1).padStart(3, "0")}`,
      title: "Gate A protected-access sequence",
      plan: {
        id: "riverside-gate-a-capacity-plan",
        title: "Gate A protected-access sequence",
        routeCompositions: riversideRecoveredProposal.plan.composedRoutes.map(
          ({ id, name, edgeIds }) => ({ id, name, edgeIds }),
        ),
        movements: riversideRecoveredProposal.plan.movements,
      },
      rationale: ["Keep every mixer on the protected Gate A circulation loop."],
      affectedObjectIds: ["gate-a", "route-gate-a-recovered-loop"],
      uncertainties: [],
    };
    const appended =
      index === 0 ? await engine.createProposal(command) : await engine.reviseProposal(command);
    if (!appended.ok) {
      throw new Error(
        `Could not append capacity proposal ${index}: ${JSON.stringify(appended.error)}`,
      );
    }
  }
  const planRevision = 4 + MAX_AGENT_SITE_ROOM_PROPOSALS;
  const rehearsed = await engine.runRehearsal({
    actorId: "codex-planning-agent",
    expectedWorldRevision: 12,
    expectedPlanRevision: planRevision,
    occurredAt: "2026-08-26T08:03:00.000Z",
    target: "candidate",
  });
  if (!rehearsed.ok)
    throw new Error(`Could not rehearse capacity fixture: ${rehearsed.error.code}`);
  const robustness = await engine.runRobustness({
    actorId: "codex-planning-agent",
    expectedWorldRevision: 12,
    expectedPlanRevision: planRevision,
    occurredAt: "2026-08-26T08:03:01.000Z",
    profile: "operational-v1",
  });
  if (!robustness.ok) {
    throw new Error(`Could not run capacity robustness: ${robustness.error.code}`);
  }
  const requested = await engine.requestReview({
    actorId: "codex-planning-agent",
    expectedWorldRevision: 12,
    expectedPlanRevision: planRevision,
    occurredAt: "2026-08-26T08:03:02.000Z",
    note: "Safe candidate retained at the agent history boundary.",
  });
  if (!requested.ok) throw new Error(`Could not request capacity review: ${requested.error.code}`);
  return { state: engine.exportState(), planRevision, reviewRequestId: requested.value.id };
}

describe("Riverside site room worker", () => {
  it("isolates access quotas by room and rejects provisioning before room allocation", async () => {
    const accessCounts = new Map<string, number>();
    let allocations = 0;
    const roomNamespace = {
      getByName: () => {
        allocations += 1;
        return {
          invoke: async () => ({
            status: 200,
            body: { ok: false, status: "rejected", summary: "stubbed" },
          }),
        };
      },
    };
    const isolatedEnv = {
      SHIFTSCAPE_PROVISIONING_MODE: "development",
      ROOM_ACCESS_LIMITER: {
        limit: async ({ key }: { readonly key: string }) => {
          const count = (accessCounts.get(key) ?? 0) + 1;
          accessCounts.set(key, count);
          return { success: count <= (key.startsWith("access-source-") ? 2 : 1) };
        },
      },
      ROOM_PROVISION_LIMITER: { limit: async () => ({ success: true }) },
      SITE_ROOMS: roomNamespace,
    };

    const firstRoomA = await worker.fetch(
      new Request("https://shiftscape.test/api/site-rooms/room-a/context"),
      isolatedEnv as never,
    );
    const blockedRoomA = await worker.fetch(
      new Request("https://shiftscape.test/api/site-rooms/room-a/context"),
      isolatedEnv as never,
    );
    const firstRoomB = await worker.fetch(
      new Request("https://shiftscape.test/api/site-rooms/room-b/context"),
      isolatedEnv as never,
    );
    const blockedRoomSpray = await worker.fetch(
      new Request("https://shiftscape.test/api/site-rooms/room-c/context"),
      isolatedEnv as never,
    );

    expect(firstRoomA.status).toBe(200);
    expect(blockedRoomA.status).toBe(429);
    expect(firstRoomB.status).toBe(200);
    expect(blockedRoomSpray.status).toBe(429);
    expect(allocations).toBe(2);

    const rejectedEnv = {
      ...isolatedEnv,
      ROOM_ACCESS_LIMITER: { limit: async () => ({ success: true }) },
      ROOM_PROVISION_LIMITER: { limit: async () => ({ success: false }) },
      SITE_ROOMS: {
        getByName: () => {
          allocations += 1;
          throw new Error("Rate rejection must happen before Durable Object allocation.");
        },
      },
    };
    const rejectedProvisioning = await worker.fetch(
      new Request("https://shiftscape.test/api/provisioning", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://shiftscape.test",
          "X-Shiftscape-Human-Capability": humanCapability,
        },
        body: JSON.stringify({ provisioning_token: "local-development" }),
      }),
      rejectedEnv as never,
    );

    expect(rejectedProvisioning.status).toBe(429);
    expect(allocations).toBe(2);
  });

  it("requires a verified signed room handle before production allocation", async () => {
    let allocations = 0;
    const productionEnv = {
      TURNSTILE_SITE_KEY: "public-site-key",
      TURNSTILE_SECRET_KEY: "server-secret-key",
      ROOM_HANDLE_SECRET: "room-handle-secret-with-at-least-thirty-two-characters",
      ROOM_ACCESS_LIMITER: { limit: async () => ({ success: true }) },
      ROOM_PROVISION_LIMITER: { limit: async () => ({ success: true }) },
      SITE_ROOMS: {
        getByName: () => {
          allocations += 1;
          return {
            invoke: async () => ({
              status: 200,
              body: { ok: true, status: "human_access_ready", summary: "ready" },
            }),
          };
        },
      },
    };
    const provision = () =>
      worker.fetch(
        new Request("https://shiftscape.test/api/provisioning", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://shiftscape.test",
            "CF-Connecting-IP": "203.0.113.8",
            "X-Shiftscape-Human-Capability": humanCapability,
          },
          body: JSON.stringify({ provisioning_token: "turnstile-token" }),
        }),
        productionEnv as never,
      );

    const unknown = await worker.fetch(
      new Request("https://shiftscape.test/api/site-rooms/random-room/context"),
      productionEnv as never,
    );
    expect(unknown.status).toBe(404);
    expect(allocations).toBe(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ success: true, action: "wrong_action", hostname: "shiftscape.test" }),
      ),
    );
    const rejected = await provision();
    expect(rejected.status).toBe(403);
    expect(allocations).toBe(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          success: true,
          action: "shiftscape_room",
          hostname: "shiftscape.test",
        }),
      ),
    );
    const issued = await provision();
    expect(issued.status).toBe(200);
    const issuedBody = (await issued.json()) as { readonly room_id: string };
    expect(issuedBody.room_id).toMatch(/^room-[a-f0-9.]+$/);
    expect(allocations).toBe(0);

    const wrongCapability = await worker.fetch(
      new Request(`https://shiftscape.test/api/site-rooms/${issuedBody.room_id}/human/claim`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://shiftscape.test",
          "CF-Connecting-IP": "203.0.113.8",
          "X-Shiftscape-Human-Capability": "f".repeat(64),
        },
        body: "{}",
      }),
      productionEnv as never,
    );
    expect(wrongCapability.status).toBe(403);
    expect(allocations).toBe(0);

    const accepted = await worker.fetch(
      new Request(`https://shiftscape.test/api/site-rooms/${issuedBody.room_id}/human/claim`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://shiftscape.test",
          "CF-Connecting-IP": "203.0.113.8",
          "X-Shiftscape-Human-Capability": humanCapability,
        },
        body: "{}",
      }),
      productionEnv as never,
    );
    expect(accepted.status).toBe(200);
    expect(allocations).toBe(1);
  });

  it("rejects a multi-record transition that would cross a room capacity ceiling", () => {
    const stamp = {
      worldRevision: 12,
      planRevision: 4,
      worldHistoryLength: 1,
      planHistoryLength: 1,
      proposalCount: 0,
      rehearsalCount: 1,
      robustnessCount: 0,
      fieldQuestionCount: 0,
      reviewRequestCount: 0,
      approvalCount: 0,
      briefingCount: 0,
      activityCount: 512,
    };
    expect(siteRoomStateExceedsCapacity(stamp)).toBe(false);
    expect(siteRoomStateExceedsCapacity({ ...stamp, activityCount: 513 })).toBe(true);
    expect(
      siteRoomStateExceedsCapacity({
        ...stamp,
        robustnessCount: MAX_SITE_ROOM_ROBUSTNESS_ARTIFACTS + 1,
      }),
    ).toBe(true);
    expect(siteRoomStateExceedsCapacity({ ...stamp, fieldQuestionCount: 129 })).toBe(true);
  });

  it("keeps state-history headroom for superintendent decisions", () => {
    const saturatedAgentStamp = {
      worldRevision: 12,
      planRevision: 100,
      worldHistoryLength: 1,
      planHistoryLength: 97,
      proposalCount: 96,
      rehearsalCount: 1,
      robustnessCount: 0,
      fieldQuestionCount: 96,
      reviewRequestCount: 0,
      approvalCount: 0,
      briefingCount: 0,
      activityCount: 98,
    };

    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, proposalCount: 97 },
        "revise_pour_proposal",
      ),
    ).toBe(true);
    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, proposalCount: 97 },
        "human_locked_world_event",
      ),
    ).toBe(false);
    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, fieldQuestionCount: 97 },
        "ask_field_question",
      ),
    ).toBe(true);
    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, fieldQuestionCount: 97 },
        "human_answer_field_question",
      ),
    ).toBe(false);
    expect(
      siteRoomStateExceedsMutationCapacity(
        {
          ...saturatedAgentStamp,
          robustnessCount: MAX_AGENT_SITE_ROOM_ROBUSTNESS_ARTIFACTS + 1,
        },
        "run_robustness_rehearsal",
      ),
    ).toBe(true);
    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, proposalCount: 97 },
        "human_approve_plan",
      ),
    ).toBe(false);
    expect(
      siteRoomStateExceedsMutationCapacity(
        { ...saturatedAgentStamp, proposalCount: 97 },
        "human_exact_undo",
      ),
    ).toBe(false);
  });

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

  it("returns an unchanged revision head unless an exact projection was requested", async () => {
    await claimRoom("revision-read");
    const unchanged = await request(
      "/api/site-rooms/revision-read/context?known_world_revision=12&known_plan_revision=4",
    );
    expect(unchanged.status).toBe(200);
    await expect(unchanged.json()).resolves.toMatchObject({
      ok: true,
      status: "unchanged",
      world_revision: 12,
      plan_revision: 4,
    });

    const projected = await request(
      "/api/site-rooms/revision-read/context?known_world_revision=12&known_plan_revision=4&object_id=gate-b",
    );
    expect(projected.status).toBe(200);
    await expect(projected.json()).resolves.toMatchObject({
      ok: true,
      status: "site_state_ready",
      objects: {
        "gate-b": { kind: "gate", state: "open" },
      },
    });
  });

  it("reads bounded exact geometry through repeated singular object_id query fields", async () => {
    await claimRoom("geometry-read");
    const response = await request(
      "/api/site-rooms/geometry-read/context?object_id=gate-b&object_id=ground-soft-utility-cut",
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
        "ground-soft-utility-cut": {
          kind: "ground_region",
          condition: "soft",
          vehicle_access: "closed",
          polygon_mm: expect.arrayContaining([
            { x: 62_000, z: 21_000 },
            { x: 76_000, z: 35_000 },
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

  it("resolves injected page context into a bounded movement-graph neighborhood", async () => {
    await claimRoom("graph-page-anchor");
    const response = await request(
      "/api/site-rooms/graph-page-anchor/movement-graph?expected_world_revision=12&expected_plan_revision=4&anchor=current_selection&max_hops=2&page_timeline_second=1800&page_visible_layer=live&page_selection_id=gate-a&page_selection_kind=gate",
    );
    expect(response.status).toBe(200);
    const body = await response.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      ok: true,
      status: "movement_graph_ready",
      anchor_node_ids: ["node-gate-a"],
      edges: expect.arrayContaining([
        expect.objectContaining({ id: "edge-a-enter" }),
        expect.objectContaining({ id: "edge-a-north" }),
      ]),
      omitted_edge_ids: ["edge-a-exit"],
      page_context: {
        timeline_second: 1_800,
        visible_layer: "live",
        selection: { id: "gate-a", kind: "gate", recognized: true },
      },
    });
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);

    const unresolved = await request(
      "/api/site-rooms/graph-page-anchor/movement-graph?expected_world_revision=12&expected_plan_revision=4&anchor=current_selection&page_timeline_second=0&page_visible_layer=live&page_selection_id=not-real&page_selection_kind=gate",
    );
    expect(unresolved.status).toBe(404);
    await expect(unresolved.json()).resolves.toMatchObject({
      ok: false,
      error_code: "page_anchor_unresolved",
    });
  });

  it("serves a capless visual companion context without granting human authority", async () => {
    const roomId = "agent-visual-context";
    await claimRoom(roomId);
    const visual = await request(`/api/site-rooms/${roomId}/context/visual`);
    expect(visual.status).toBe(200);
    await expect(visual.json()).resolves.toMatchObject({
      ok: true,
      context: {
        world_revision: 12,
        plan_revision: 4,
        world: { snapshot: { name: "Riverside Medical Center — East Wing Concrete Pour" } },
        activity: [],
      },
    });

    const protectedFull = await request(`/api/site-rooms/${roomId}/context/full`);
    expect(protectedFull.status).toBe(403);
    const unauthorizedHumanEdit = await request(`/api/site-rooms/${roomId}/human/world-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(gateBClosure("agent-cannot-edit-0001")),
    });
    expect(unauthorizedHumanEdit.status).toBe(403);
  });

  it("turns deictic field questions into human-only typed world truth and stale-plan recovery", async () => {
    const roomId = "field-question-collaboration";
    const created = await post(
      roomId,
      "proposals/create",
      gateBProposal("field-question-proposal-0001"),
    );
    expect(created.status).toBe(200);
    const createdBody = await created.json<{
      readonly proposal_id: string;
      readonly proposal_revision: number;
    }>();

    const humanCannotAsk = await request(`/api/site-rooms/${roomId}/field-questions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Shiftscape-Human-Capability": humanCapability,
      },
      body: JSON.stringify({
        operation_id: "human-cannot-ask-0001",
        expected_world_revision: 12,
        expected_plan_revision: 5,
        page_context: {
          selection: { id: "gate-b", kind: "gate" },
          timeline_second: 2_100,
          visible_layer: "proposal",
        },
        question_kind: "gate_availability",
        target_ref: "current_selection",
        question: "Will this gate be open?",
      }),
    });
    expect(humanCannotAsk.status).toBe(403);
    await expect(humanCannotAsk.json()).resolves.toMatchObject({
      ok: false,
      error_code: "agent_tool_required",
    });

    const beforeMismatch = await storedStateJson(roomId);
    const mismatch = await post(roomId, "field-questions", {
      operation_id: "field-target-mismatch-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      page_context: {
        selected_ground_region_id: "ground-soft-utility-cut",
        timeline_second: 2_100,
        visible_layer: "proposal",
      },
      question_kind: "gate_availability",
      target_ref: "selected_ground_region",
      question: "Will this selected ground region be available as a gate?",
    });
    expect(mismatch.status).toBe(400);
    await expect(mismatch.json()).resolves.toMatchObject({
      ok: false,
      error_code: "validation_failed",
    });
    expect(await storedStateJson(roomId)).toBe(beforeMismatch);

    const stream = await request(`/api/site-rooms/${roomId}/stream`, {
      headers: { Origin: origin, Upgrade: "websocket" },
    });
    expect(stream.status).toBe(101);
    const webSocket = stream.webSocket;
    if (webSocket === null) throw new Error("Expected a field-question room stream.");
    webSocket.accept();
    const nextStreamMessage = () =>
      new Promise<string>((resolve) => {
        webSocket.addEventListener("message", (event) => resolve(String(event.data)), {
          once: true,
        });
      });

    const askedGateMessage = nextStreamMessage();
    const askedGate = await post(roomId, "field-questions", {
      operation_id: "field-gate-ask-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      page_context: {
        selection: { id: "gate-b", kind: "gate" },
        timeline_second: 2_100,
        visible_layer: "proposal",
      },
      question_kind: "gate_availability",
      target_ref: "current_selection",
      question: "Will Gate B remain open for outbound mixers during the pour?",
    });
    expect(askedGate.status).toBe(200);
    const askedGateBody = await askedGate.json<{
      readonly field_question: { readonly id: string };
    }>();
    expect(askedGateBody).toMatchObject({
      ok: true,
      status: "field_question_asked",
      world_revision: 12,
      plan_revision: 5,
      proposal_fresh: true,
      field_question: {
        id: "field-question-1",
        kind: "gate_availability",
        target_id: "gate-b",
        status: "pending",
      },
      focus: { target_id: "gate-b", point_mm: { x: 105_000, z: 65_000 } },
    });
    expect(JSON.stringify(askedGateBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);
    await expect(askedGateMessage).resolves.toBe(
      JSON.stringify({
        type: "room_changed",
        world_revision: 12,
        plan_revision: 5,
        operation_id: "field-gate-ask-0001",
      }),
    );

    const pending = await fullContext(roomId);
    expect(pending.context.pending_field_question).toMatchObject({
      id: "field-question-1",
      target_id: "gate-b",
    });

    const agentCannotAnswer = await request(
      `/api/site-rooms/${roomId}/human/field-questions/answer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
          operation_id: "agent-cannot-answer-0001",
          expected_world_revision: 12,
          expected_plan_revision: 5,
          question_id: askedGateBody.field_question.id,
          answer: {
            kind: "gate_availability",
            state: "closed",
            note: "Agent tried to commit field truth.",
          },
        }),
      },
    );
    expect(agentCannotAnswer.status).toBe(403);

    const wrongRevision = await post(roomId, "human/field-questions/answer", {
      operation_id: "field-gate-wrong-revision-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      question_id: askedGateBody.field_question.id,
      answer: {
        kind: "gate_availability",
        state: "closed",
        note: "Gate B is reserved for hospital access.",
      },
    });
    expect(wrongRevision.status).toBe(409);
    await expect(wrongRevision.json()).resolves.toMatchObject({
      ok: false,
      error_code: "revision_conflict",
      world_revision: 12,
      plan_revision: 5,
    });

    const answeredGateMessage = nextStreamMessage();
    const answeredGate = await post(roomId, "human/field-questions/answer", {
      operation_id: "field-gate-answer-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      question_id: askedGateBody.field_question.id,
      answer: {
        kind: "gate_availability",
        state: "closed",
        note: "Gate B is reserved for hospital access throughout the pour.",
      },
    });
    expect(answeredGate.status).toBe(200);
    const answeredGateBody = await answeredGate.json<Record<string, unknown>>();
    expect(answeredGateBody).toMatchObject({
      ok: true,
      status: "field_truth_locked",
      world_revision: 13,
      plan_revision: 5,
      proposal_fresh: false,
      field_question: {
        id: "field-question-1",
        status: "answered",
        answer_world_revision: 13,
      },
    });
    expect(JSON.stringify(answeredGateBody).length).toBeLessThanOrEqual(
      SITE_TOOL_OUTPUT_BUDGET_CHARS,
    );
    await expect(answeredGateMessage).resolves.toBe(
      JSON.stringify({
        type: "room_changed",
        world_revision: 13,
        plan_revision: 5,
        operation_id: "field-gate-answer-0001",
      }),
    );

    const afterGate = await fullContext(roomId);
    expect(afterGate.context.pending_field_question).toBeUndefined();
    expect(afterGate.context.field_questions).toMatchObject([
      {
        id: "field-question-1",
        target_id: "gate-b",
        status: "answered",
        answer: { world_revision: 13 },
      },
    ]);
    expect(afterGate.context.world.snapshot.gates).toContainEqual(
      expect.objectContaining({ id: "gate-b", state: "closed" }),
    );
    expect(afterGate.context.proposal_freshness?.fresh).toBe(false);

    const stale = await post(roomId, "rehearsals/run", {
      operation_id: "field-answer-stale-rehearsal-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: createdBody.proposal_revision,
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      ok: false,
      error_code: "plan_stale",
      world_revision: 13,
      plan_revision: 5,
    });

    const askedGround = await post(roomId, "field-questions", {
      operation_id: "field-ground-ask-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      page_context: {
        selection: { id: "ground-soft-utility-cut", kind: "ground-region" },
        selected_ground_region_id: "ground-soft-utility-cut",
        timeline_second: 2_100,
        visible_layer: "live",
      },
      question_kind: "ground_condition",
      target_ref: "selected_ground_region",
      question: "What did the proof roll confirm for this utility-cut ground?",
    });
    expect(askedGround.status).toBe(200);
    const askedGroundBody = await askedGround.json<{
      readonly field_question: { readonly id: string };
    }>();
    expect(askedGroundBody).toMatchObject({
      status: "field_question_asked",
      world_revision: 13,
      plan_revision: 5,
      field_question: {
        id: "field-question-2",
        kind: "ground_condition",
        target_id: "ground-soft-utility-cut",
      },
    });

    const answeredGround = await post(roomId, "human/field-questions/answer", {
      operation_id: "field-ground-answer-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      question_id: askedGroundBody.field_question.id,
      answer: {
        kind: "ground_condition",
        condition: "firm",
        vehicle_access: "open",
        note: "Proof roll passed after stone placement; supervised access is open.",
      },
    });
    expect(answeredGround.status).toBe(200);
    await expect(answeredGround.json()).resolves.toMatchObject({
      ok: true,
      status: "field_truth_locked",
      world_revision: 14,
      plan_revision: 5,
      proposal_fresh: false,
    });

    const final = await fullContext(roomId);
    expect(final.context.field_questions).toHaveLength(2);
    expect(final.context.field_questions.every((question) => question.status === "answered")).toBe(
      true,
    );
    expect(final.context.world.snapshot.movement_graph.ground_regions).toContainEqual(
      expect.objectContaining({
        id: "ground-soft-utility-cut",
        condition: "firm",
        vehicle_access: "open",
      }),
    );

    const visual = await request(`/api/site-rooms/${roomId}/context/visual`);
    expect(visual.status).toBe(200);
    await expect(visual.json()).resolves.toMatchObject({
      ok: true,
      context: {
        world_revision: 14,
        field_questions: [
          { id: "field-question-1", status: "answered" },
          { id: "field-question-2", status: "answered" },
        ],
      },
    });
    const closed = new Promise<void>((resolve) => {
      webSocket.addEventListener("close", () => resolve(), { once: true });
    });
    webSocket.close(1000, "field-question test complete");
    await closed;
  }, 30_000);

  it("persists one deterministic bounded robustness artifact and gates review on its result", async () => {
    const roomId = "robustness-evidence";
    const created = await post(
      roomId,
      "proposals/create",
      gateBProposal("robustness-proposal-0001"),
    );
    expect(created.status).toBe(200);
    const createdBody = await created.json<{
      readonly proposal_id: string;
      readonly proposal_revision: number;
    }>();
    const candidate = await post(roomId, "rehearsals/run", {
      operation_id: "robustness-opening-rehearsal-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      target: "candidate",
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: createdBody.proposal_revision,
    });
    expect(candidate.status).toBe(200);

    const arbitrary = await post(roomId, "rehearsals/robustness", {
      operation_id: "robustness-arbitrary-rejected-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: createdBody.proposal_revision,
      profile: "operational-v1",
      perturbations: [{ kind: "truck_delay", truck_id: "truck-01", delay_seconds: 9_999 }],
    });
    expect(arbitrary.status).toBe(400);
    await expect(arbitrary.json()).resolves.toMatchObject({
      ok: false,
      error_code: "validation_failed",
    });

    const wrongProposal = await post(roomId, "rehearsals/robustness", {
      operation_id: "robustness-wrong-proposal-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: 6,
      profile: "operational-v1",
    });
    expect(wrongProposal.status).toBe(409);

    const robustnessInput = {
      operation_id: "robustness-opening-run-0001",
      expected_world_revision: 12,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: createdBody.proposal_revision,
      profile: "operational-v1",
    } as const;
    const first = await post(roomId, "rehearsals/robustness", robustnessInput);
    expect(first.status).toBe(200);
    const firstBody = await first.json<{
      readonly robustness_id: string;
      readonly robustness: {
        readonly robust: boolean;
        readonly scenario_count: number;
        readonly passed_scenario_count: number;
        readonly worst_scenario: { readonly id: string; readonly passed: boolean };
      };
    }>();
    expect(firstBody).toMatchObject({
      ok: true,
      status: "robustness_ready",
      world_revision: 12,
      plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      robustness_id: "robustness-1",
      robustness: {
        profile: "operational-v1",
        robust: expect.any(Boolean),
        scenario_count: expect.any(Number),
        passed_scenario_count: expect.any(Number),
        worst_scenario: { id: expect.any(String), passed: expect.any(Boolean) },
      },
    });
    expect(JSON.stringify(firstBody).length).toBeLessThanOrEqual(SITE_TOOL_OUTPUT_BUDGET_CHARS);

    const stateAfterFirst = await storedStateJson(roomId);
    const replay = await post(roomId, "rehearsals/robustness", robustnessInput);
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(await storedStateJson(roomId)).toBe(stateAfterFirst);

    const secondOperation = await post(roomId, "rehearsals/robustness", {
      ...robustnessInput,
      operation_id: "robustness-opening-run-0002",
    });
    expect(secondOperation.status).toBe(200);
    await expect(secondOperation.json()).resolves.toMatchObject({
      robustness_id: firstBody.robustness_id,
      robustness: {
        robust: firstBody.robustness.robust,
        worst_scenario: { id: firstBody.robustness.worst_scenario.id },
      },
    });
    expect(await storedStateJson(roomId)).toBe(stateAfterFirst);
    expect(JSON.parse(stateAfterFirst) as { robustnessHistory: readonly unknown[] }).toMatchObject({
      robustnessHistory: [{ id: "robustness-1" }],
    });

    const openingContext = await fullContext(roomId);
    expect(openingContext.context.current_robustness).toMatchObject({
      id: "robustness-1",
      proposal_id: createdBody.proposal_id,
      report: {
        profile: "operational-v1",
        robust: firstBody.robustness.robust,
        scenario_count: firstBody.robustness.scenario_count,
      },
    });
    const visual = await request(`/api/site-rooms/${roomId}/context/visual`);
    expect(visual.status).toBe(200);
    await expect(visual.json()).resolves.toMatchObject({
      ok: true,
      context: {
        current_robustness: {
          id: "robustness-1",
          report: { robust: firstBody.robustness.robust },
        },
      },
    });

    const changed = await post(
      roomId,
      "human/world-events",
      gateBClosure("robustness-gate-b-closure-0001", 12, 5),
    );
    expect(changed.status).toBe(200);
    expect((await fullContext(roomId)).context.current_robustness).toBeUndefined();
    const stale = await post(roomId, "rehearsals/robustness", {
      operation_id: "robustness-stale-run-0001",
      expected_world_revision: 13,
      expected_plan_revision: 5,
      proposal_id: createdBody.proposal_id,
      expected_proposal_revision: createdBody.proposal_revision,
      profile: "operational-v1",
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({
      ok: false,
      status: "stale",
      error_code: "plan_stale",
      world_revision: 13,
      plan_revision: 5,
    });
  }, 30_000);

  it("rejects whole-route selection and discontinuous edge composition before persistence", async () => {
    const roomId = "route-boundary";
    const routeSelection = await post(roomId, "proposals/create", {
      ...gateBProposal("route-selection-rejected-0001"),
      movements: gateBArrivals.slice(0, 1).map((scheduledArrivalSecond) => ({
        truck_id: "truck-01",
        route_id: "route-gate-b-north-loop",
        scheduled_arrival_second: scheduledArrivalSecond,
      })),
    });
    expect(routeSelection.status).toBe(400);
    await expect(routeSelection.json()).resolves.toMatchObject({
      ok: false,
      error_code: "validation_failed",
    });

    const before = await storedStateJson(roomId);
    const discontinuous = await post(roomId, "proposals/create", {
      ...gateBProposal("route-discontinuity-rejected-0001"),
      movements: gateBArrivals.slice(0, 1).map((scheduledArrivalSecond) => ({
        truck_id: "truck-01",
        edge_ids: ["edge-a-enter", "edge-b-north-west"],
        scheduled_arrival_second: scheduledArrivalSecond,
      })),
    });
    expect(discontinuous.status).toBe(400);
    await expect(discontinuous.json()).resolves.toMatchObject({
      ok: false,
      error_code: "validation_failed",
    });
    expect(await storedStateJson(roomId)).toBe(before);
  });

  it("returns hardened same-origin API responses without enabling CORS", async () => {
    await claimRoom("security");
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

  it("binds human authority to the first cryptographic room capability", async () => {
    const roomId = "capability-boundary";
    const wrongCapability = "b".repeat(64);

    const agentRead = await request(`/api/site-rooms/${roomId}/context`);
    expect(agentRead.status).toBe(409);
    await expect(agentRead.json()).resolves.toMatchObject({
      error_code: "room_not_provisioned",
    });
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), (instance, state) => {
      void instance;
      expect(
        state.storage.sql
          .exec<{ readonly count: number }>(
            `SELECT COUNT(*) AS count
             FROM sqlite_master
             WHERE type = 'table'
               AND name IN ('_sql_schema_migrations', 'site_room_metadata', 'site_room_state', 'site_room_operations')`,
          )
          .one().count,
      ).toBe(0);
    });

    const missingFullContext = await request(`/api/site-rooms/${roomId}/context/full`);
    expect(missingFullContext.status).toBe(409);
    await expect(missingFullContext.json()).resolves.toMatchObject({
      error_code: "room_not_provisioned",
    });

    const claim = await request(`/api/site-rooms/${roomId}/human/claim`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Shiftscape-Human-Capability": humanCapability,
      },
      body: "{}",
    });
    expect(claim.status).toBe(200);

    const secondClaim = await request(`/api/site-rooms/${roomId}/human/claim`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Shiftscape-Human-Capability": wrongCapability,
      },
      body: "{}",
    });
    expect(secondClaim.status).toBe(403);

    for (const route of [
      "human/world-events",
      "human/field-questions/answer",
      "human/approvals",
      "human/undo",
    ] as const) {
      for (const capability of [undefined, wrongCapability]) {
        const rejected = await request(`/api/site-rooms/${roomId}/${route}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: origin,
            ...(capability === undefined ? {} : { "X-Shiftscape-Human-Capability": capability }),
          },
          body: "{}",
        });
        expect(rejected.status).toBe(403);
        await expect(rejected.json()).resolves.toMatchObject({
          error_code: "human_capability_required",
        });
      }
    }

    const originalFullContext = await request(`/api/site-rooms/${roomId}/context/full`, {
      headers: { "X-Shiftscape-Human-Capability": humanCapability },
    });
    expect(originalFullContext.status).toBe(200);
    const agentReadAfterClaim = await request(`/api/site-rooms/${roomId}/context`);
    expect(agentReadAfterClaim.status).toBe(200);
  });

  it("bounds rejected idempotency replay without consuming successful capacity", async () => {
    const roomId = "bounded-operations";
    await fullContext(roomId);

    const malformed = await post(roomId, "proposals/create", {
      operation_id: "malformed-operation-0001",
      expected_world_revision: 12,
      expected_plan_revision: 4,
    });
    expect(malformed.status).toBe(400);

    const stub = env.SITE_ROOMS.getByName(roomId);
    await runInDurableObject(stub, (instance, state) => {
      void instance;
      expect(
        state.storage.sql
          .exec<{ readonly count: number }>("SELECT COUNT(*) AS count FROM site_room_operations")
          .one().count,
      ).toBe(0);
    });

    let latestRejectedBody: Record<string, unknown> | undefined;
    for (let index = 0; index < MAX_REJECTED_SITE_ROOM_OPERATIONS + 8; index += 1) {
      const operationId = `bounded-rejection-${String(index).padStart(4, "0")}`;
      const rejected = await post(roomId, "proposals/create", {
        ...gateBProposal(operationId),
        expected_world_revision: 11,
      });
      expect(rejected.status).toBe(409);
      latestRejectedBody = await rejected.json<Record<string, unknown>>();
    }

    const retained = await runInDurableObject(stub, (instance, state) => {
      void instance;
      return state.storage.sql
        .exec<{ readonly count: number }>(
          `SELECT COUNT(*) AS count
           FROM site_room_operations
           WHERE response_status >= 400`,
        )
        .one().count;
    });
    expect(retained).toBe(MAX_REJECTED_SITE_ROOM_OPERATIONS);

    const replayed = await post(roomId, "proposals/create", {
      ...gateBProposal(
        `bounded-rejection-${String(MAX_REJECTED_SITE_ROOM_OPERATIONS + 7).padStart(4, "0")}`,
      ),
      expected_world_revision: 11,
    });
    expect(replayed.status).toBe(409);
    await expect(replayed.json()).resolves.toEqual(latestRejectedBody);

    const accepted = await post(
      roomId,
      "proposals/create",
      gateBProposal("agent-after-rejection-window-0001"),
    );
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 5,
      operation_id: "agent-after-rejection-window-0001",
    });
    await expect(fullContext(roomId)).resolves.toMatchObject({
      context: { world_revision: 12, plan_revision: 5 },
    });
  }, 60_000);

  it("does not expose an uncommitted cached mutation after an unexpected exception", async () => {
    const roomId = "detached-mutation-cache";
    await fullContext(roomId);
    const storedBefore = await storedStateJson(roomId);
    const original = SiteRoomEngine.prototype.createProposal;
    const injected = vi
      .spyOn(SiteRoomEngine.prototype, "createProposal")
      .mockImplementationOnce(async function (
        this: SiteRoomEngine,
        input: Parameters<SiteRoomEngine["createProposal"]>[0],
      ) {
        const created = await original.call(this, input);
        if (!created.ok) return created;
        throw new Error("Injected pre-commit failure");
      });

    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), async (instance) => {
      const siteRoom = instance as unknown as SiteRoom;
      await expect(
        siteRoom.invoke({
          roomId,
          route: "create_pour_proposal",
          body: gateBProposal("detached-cache-failure-0001"),
        }),
      ).rejects.toThrow("Injected pre-commit failure");
    });
    injected.mockRestore();

    expect(await storedStateJson(roomId)).toBe(storedBefore);
    const contextAfterFailure = await fullContext(roomId);
    expect(contextAfterFailure).toMatchObject({
      context: { world_revision: 12, plan_revision: 4 },
    });
    expect(contextAfterFailure.context).not.toHaveProperty("active_proposal");
  });

  it("bounds successful no-op replays without consuming agent mutation capacity", async () => {
    const roomId = "bounded-noop-replay";
    await fullContext(roomId);
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), async (instance) => {
      const siteRoom = instance as unknown as SiteRoom;
      for (let index = 0; index < MAX_AGENT_SITE_ROOM_OPERATIONS + 8; index += 1) {
        const response = await siteRoom.invoke({
          roomId,
          route: "run_pour_rehearsal",
          body: {
            operation_id: `bounded-noop-${String(index).padStart(4, "0")}`,
            expected_world_revision: 12,
            expected_plan_revision: 4,
            target: "baseline",
          },
        });
        expect(response.status).toBe(200);
      }
    });

    const retained = await runInDurableObject(
      env.SITE_ROOMS.getByName(roomId),
      (instance, state) => {
        void instance;
        return state.storage.sql
          .exec<{ readonly count: number }>(
            `SELECT COUNT(*) AS count
             FROM site_room_operations
             WHERE state_changed = 0`,
          )
          .one().count;
      },
    );
    expect(retained).toBe(MAX_REJECTED_SITE_ROOM_OPERATIONS);

    const accepted = await post(
      roomId,
      "proposals/create",
      gateBProposal("agent-after-noop-window-0001"),
    );
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 5,
      operation_id: "agent-after-noop-window-0001",
    });
  }, 60_000);

  it("reserves mutation capacity for superintendent decisions", async () => {
    const roomId = "human-operation-reserve";
    await fullContext(roomId);
    const stub = env.SITE_ROOMS.getByName(roomId);
    await runInDurableObject(stub, (instance, state) => {
      void instance;
      state.storage.sql.exec(
        `WITH RECURSIVE sequence(value) AS (
           SELECT 1
           UNION ALL
           SELECT value + 1 FROM sequence WHERE value < ?
         )
         INSERT INTO site_room_operations
           (operation_id, route, payload_hash, response_status, response_json, created_at, state_changed)
         SELECT printf('agent-reserve-%04d', value), 'run_pour_rehearsal',
                printf('%064d', value), 200, '{}', datetime('now'), 1
         FROM sequence`,
        MAX_AGENT_SITE_ROOM_OPERATIONS,
      );
    });

    const blockedAgent = await post(
      roomId,
      "proposals/create",
      gateBProposal("agent-reserve-blocked-0001"),
    );
    expect(blockedAgent.status).toBe(429);
    await expect(blockedAgent.json()).resolves.toMatchObject({
      error_code: "room_capacity_reached",
      operation_id: "agent-reserve-blocked-0001",
    });

    const humanChange = await post(
      roomId,
      "human/world-events",
      gateBClosure("human-reserved-change-0001"),
    );
    expect(humanChange.status).toBe(200);
    await expect(humanChange.json()).resolves.toMatchObject({
      ok: true,
      world_revision: 13,
      plan_revision: 4,
    });
  });

  it("preserves human approval, exact undo, and field edits after real agent history saturation", async () => {
    const roomId = "human-state-history-reserve";
    await fullContext(roomId);
    const saturated = await saturatedAgentHistory();
    const saturatedStateJson = JSON.stringify(saturated.state);
    const saturatedCheckpoint = await trustedStateCheckpoint(saturatedStateJson);
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), (instance, state) => {
      void instance;
      state.storage.transactionSync(() => {
        state.storage.sql.exec(
          "UPDATE site_room_state SET state_json = ?, updated_at = ? WHERE singleton = 1",
          saturatedStateJson,
          "2026-08-26T08:03:01.000Z",
        );
        state.storage.sql.exec(
          "UPDATE site_room_metadata SET validated_state_digest = ? WHERE singleton = 1",
          saturatedCheckpoint,
        );
      });
    });

    const blockedAgent = await post(roomId, "proposals/revise", {
      operation_id: "agent-state-reserve-blocked-0001",
      expected_world_revision: 12,
      expected_plan_revision: saturated.planRevision,
      proposal_id: `capacity-proposal-${String(MAX_AGENT_SITE_ROOM_PROPOSALS).padStart(3, "0")}`,
      expected_proposal_revision: saturated.planRevision,
      reason: "This no-op revision must not consume superintendent headroom.",
      changes: [
        {
          kind: "reschedule_truck",
          truck_id: "truck-01",
          scheduled_arrival_second: 1_800,
        },
      ],
    });
    expect(blockedAgent.status).toBe(429);

    const approved = await post(roomId, "human/approvals", {
      operation_id: "human-state-reserve-approve-0001",
      expected_world_revision: 12,
      expected_plan_revision: saturated.planRevision,
      request_id: saturated.reviewRequestId,
      note: "Approve the exact safe candidate at the bounded history edge.",
    });
    expect(approved.status).toBe(200);

    const approvedContext = await fullContext(roomId);
    const reversible = approvedContext.context.latest_reversible_change;
    if (reversible === undefined) throw new Error("Expected a reversible proposal at capacity.");
    const undone = await post(roomId, "human/undo", {
      operation_id: "human-state-reserve-undo-0001",
      expected_world_revision: 12,
      expected_plan_revision: saturated.planRevision,
      target_activity_id: reversible.activity_id,
      reason: "Exercise the plan-history reserve without deleting the audit trail.",
    });
    expect(undone.status).toBe(200);
    await expect(undone.json()).resolves.toMatchObject({
      ok: true,
      status: "change_undone",
      plan_revision: saturated.planRevision + 1,
    });

    const fieldChange = await post(
      roomId,
      "human/world-events",
      gateBClosure("human-state-reserve-world-0001", 12, saturated.planRevision + 1),
    );
    expect(fieldChange.status).toBe(200);
    await expect(fieldChange.json()).resolves.toMatchObject({
      ok: true,
      status: "world_changed",
      world_revision: 13,
      plan_revision: saturated.planRevision + 1,
    });
  }, 60_000);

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

  it("fails closed when persisted state no longer matches its trusted checkpoint", async () => {
    const roomId = "tampered-evidence-checkpoint";
    await fullContext(roomId);
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), async (instance, state) => {
      void instance;
      const row = state.storage.sql
        .exec<{ readonly state_json: string }>(
          "SELECT state_json FROM site_room_state WHERE singleton = 1",
        )
        .one();
      const persisted = JSON.parse(row.state_json) as {
        rehearsalHistory: Array<{
          report: { metrics: { conflictCount: number } };
          resultDigest: string;
          readonly [key: string]: unknown;
        }>;
      };
      const baseline = persisted.rehearsalHistory[0];
      if (baseline === undefined) throw new Error("Expected persisted opening evidence.");
      baseline.report.metrics.conflictCount += 1;
      baseline.resultDigest = await sha256Hex({ ...baseline, resultDigest: undefined });
      state.storage.sql.exec(
        "UPDATE site_room_state SET state_json = ?, updated_at = ? WHERE singleton = 1",
        JSON.stringify(persisted),
        "2026-08-26T18:00:00.000Z",
      );
    });
    await evictDurableObject(env.SITE_ROOMS.getByName(roomId));

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await request(`/api/site-rooms/${roomId}/context/full`, {
      headers: {
        Origin: origin,
        "X-Shiftscape-Human-Capability": humanCapability,
      },
    });
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error_code: "internal_state_invalid",
    });
  });

  it("rejects rollback to an earlier internally valid state without ratcheting the checkpoint", async () => {
    const roomId = "persisted-state-rollback";
    await fullContext(roomId);
    const openingState = await storedStateJson(roomId);
    const changed = await post(
      roomId,
      "human/world-events",
      gateBClosure("human-checkpoint-rollback-0001"),
    );
    expect(changed.status).toBe(200);
    const trustedChangedState = await storedStateJson(roomId);
    expect(trustedChangedState).not.toBe(openingState);

    const trustedCheckpoint = await runInDurableObject(
      env.SITE_ROOMS.getByName(roomId),
      (instance, state) => {
        void instance;
        const checkpoint = state.storage.sql
          .exec<{ readonly validated_state_digest: string }>(
            "SELECT validated_state_digest FROM site_room_metadata WHERE singleton = 1",
          )
          .one().validated_state_digest;
        state.storage.sql.exec(
          "UPDATE site_room_state SET state_json = ?, updated_at = ? WHERE singleton = 1",
          openingState,
          "2026-08-26T18:05:00.000Z",
        );
        return checkpoint;
      },
    );
    await evictDurableObject(env.SITE_ROOMS.getByName(roomId));

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await request(`/api/site-rooms/${roomId}/context/full`, {
      headers: {
        Origin: origin,
        "X-Shiftscape-Human-Capability": humanCapability,
      },
    });
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error_code: "internal_state_invalid",
    });
    const checkpointAfter = await runInDurableObject(
      env.SITE_ROOMS.getByName(roomId),
      (instance, state) => {
        void instance;
        return state.storage.sql
          .exec<{ readonly validated_state_digest: string }>(
            "SELECT validated_state_digest FROM site_room_metadata WHERE singleton = 1",
          )
          .one().validated_state_digest;
      },
    );
    expect(checkpointAfter).toBe(trustedCheckpoint);
  });

  it("rejects contradictory locked edits to the same physical target", async () => {
    const roomId = "locked-target-room";
    await post(roomId, "human/world-events", gateBClosure("human-lock-gate-b-0001"));

    const response = await post(roomId, "human/world-events", {
      operation_id: "human-reopen-gate-b-0001",
      expected_world_revision: 13,
      expected_plan_revision: 4,
      edit: {
        kind: "set_gate_state",
        gate_id: "gate-b",
        state: "open",
        reason: "Attempt to contradict the active closed-gate lock.",
      },
    });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error_code: "invalid_operation",
      world_revision: 13,
      plan_revision: 4,
    });
    await expect(fullContext(roomId)).resolves.toMatchObject({
      context: {
        world_revision: 13,
        world: {
          snapshot: {
            gates: expect.arrayContaining([
              expect.objectContaining({ id: "gate-b", state: "closed" }),
            ]),
            locked_constraints: [
              expect.objectContaining({ gate_id: "gate-b", required_state: "closed" }),
            ],
          },
        },
      },
    });
  });

  it("broadcasts only the committed W/P head over a hibernatable stream", async () => {
    await claimRoom("stream-room");
    const invalidStream = await request("/api/site-rooms/stream-room/stream", {
      headers: {
        Origin: origin,
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": "shiftscape-human.not-a-capability",
      },
    });
    expect(invalidStream.status).toBe(400);
    await expect(invalidStream.json()).resolves.toMatchObject({
      error_code: "stream_protocol_invalid",
    });
    const humanProtocol = `shiftscape-human.${humanCapability}`;
    const stream = await request("/api/site-rooms/stream-room/stream", {
      headers: {
        Origin: origin,
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": humanProtocol,
      },
    });
    expect(stream.status).toBe(101);
    expect(stream.headers.get("Sec-WebSocket-Protocol")).toBe(humanProtocol);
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
  }, 30_000);

  it("bounds realtime stream admission before creating a WebSocket pair", () => {
    expect(siteRoomStreamCapacityReached(0)).toBe(false);
    expect(
      siteRoomStreamCapacityReached(
        MAX_AGENT_SITE_ROOM_STREAMS - 1,
        "agent",
        MAX_AGENT_SITE_ROOM_STREAMS - 1,
      ),
    ).toBe(false);
    expect(
      siteRoomStreamCapacityReached(
        MAX_AGENT_SITE_ROOM_STREAMS,
        "agent",
        MAX_AGENT_SITE_ROOM_STREAMS,
      ),
    ).toBe(true);
    expect(
      siteRoomStreamCapacityReached(
        MAX_AGENT_SITE_ROOM_STREAMS,
        "human",
        MAX_AGENT_SITE_ROOM_STREAMS,
      ),
    ).toBe(false);
    expect(siteRoomStreamCapacityReached(MAX_SITE_ROOM_STREAMS)).toBe(true);
    expect(siteRoomStreamCapacityReached(MAX_SITE_ROOM_STREAMS + 1)).toBe(true);
  });

  it("does not echo an abnormal peer-close code into an already closed stream", () => {
    const webSocket = { close: vi.fn() } as unknown as WebSocket;

    SiteRoom.prototype.webSocketClose(webSocket, 1006, "peer disconnected");

    expect(webSocket.close).not.toHaveBeenCalled();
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
    const compact = await request(`/api/site-rooms/${roomId}/context?include=activity`);
    expect(compact.status).toBe(200);
    await expect(compact.json()).resolves.toMatchObject({
      latest_reversible_change: {
        activity_id: reversible.activity_id,
        kind: "plan",
        from_revision: 4,
        to_revision: 5,
        actor_id: "codex-planning-agent",
        actor_kind: "agent",
        agent_undo_allowed: true,
      },
    });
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

    const restarted = await post(roomId, "proposals/create", {
      ...gateBProposal("agent-restart-after-undo-0001"),
      expected_plan_revision: 6,
      title: "Fresh Gate B sequence after withdrawn ghost",
    });
    expect(restarted.status).toBe(200);
    const restartedBody = await restarted.json<{
      readonly proposal_id: string;
      readonly proposal_revision: number;
    }>();
    expect(restartedBody).toMatchObject({
      ok: true,
      world_revision: 12,
      plan_revision: 7,
      proposal_revision: 7,
    });

    const rehearsed = await post(roomId, "rehearsals/run", {
      operation_id: "agent-rehearse-after-undo-0001",
      expected_world_revision: 12,
      expected_plan_revision: 7,
      target: "candidate",
      proposal_id: restartedBody.proposal_id,
      expected_proposal_revision: restartedBody.proposal_revision,
    });
    expect(rehearsed.status).toBe(200);
    await expect(rehearsed.json()).resolves.toMatchObject({
      ok: true,
      status: "rehearsal_ready",
      world_revision: 12,
      plan_revision: 7,
    });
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
    const createdContext = await fullContext(roomId);
    const composedRoute = createdContext.context.active_proposal?.proposal.plan.composed_routes[0];
    expect(composedRoute?.edge_ids).toEqual(openingHybridEdges);
    expect(createdContext.context.world.snapshot.routes).not.toContainEqual(
      expect.objectContaining({ id: composedRoute?.id }),
    );
    expect(
      createdContext.context.active_proposal?.proposal.plan.movements.every(
        (movement) => movement.route_id === composedRoute?.id,
      ),
    ).toBe(true);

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
    const revisedContext = await fullContext(roomId);
    expect(revisedContext.context.active_proposal?.proposal.title).toBe(
      "Gate A · service road composed circulation sequence",
    );
    expect(revisedContext.context.active_proposal?.proposal.plan.title).toBe(
      "Gate A · service road composed circulation sequence",
    );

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

    const robustness = await post(roomId, "rehearsals/robustness", {
      operation_id: "agent-robustness-recovered-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      proposal_id: revisedBody.proposal_id,
      expected_proposal_revision: 6,
      profile: "operational-v1",
    });
    expect(robustness.status).toBe(200);
    const robustnessBody = await robustness.json<{
      readonly robustness_id: string;
      readonly robustness: {
        readonly robust: boolean;
        readonly scenario_count: number;
        readonly passed_scenario_count: number;
      };
    }>();
    expect(robustnessBody).toMatchObject({
      ok: true,
      status: "robustness_ready",
      world_revision: 13,
      plan_revision: 6,
      robustness_id: expect.any(String),
      robustness: {
        robust: expect.any(Boolean),
        scenario_count: expect.any(Number),
        passed_scenario_count: expect.any(Number),
      },
    });
    expect(JSON.stringify(robustnessBody).length).toBeLessThanOrEqual(
      SITE_TOOL_OUTPUT_BUDGET_CHARS,
    );

    const review = await post(roomId, "reviews/request", {
      operation_id: "agent-review-0001",
      expected_world_revision: 13,
      expected_plan_revision: 6,
      proposal_id: revisedBody.proposal_id,
      expected_proposal_revision: 6,
      rehearsal_id: recoveredBody.rehearsal_id,
      note: "Recovered plan is ready for superintendent review.",
    });
    if (!robustnessBody.robustness.robust) {
      expect(review.status).toBe(428);
      await expect(review.json()).resolves.toMatchObject({
        ok: false,
        error_code: "robustness_required",
      });
      return;
    }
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
  }, 60_000);
});
