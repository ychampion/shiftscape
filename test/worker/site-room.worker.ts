import { env } from "cloudflare:workers";
import { evictDurableObject, reset, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../../src/webmcp/site-contracts.js";
import { SiteRoomEngine } from "../../src/room/engine.js";
import {
  createRiversideWorld,
  riversideBaselinePlan,
  riversideRecoveredProposal,
} from "../../src/site/index.js";
import worker from "../../worker/index.js";
import {
  MAX_AGENT_SITE_ROOM_OPERATIONS,
  MAX_AGENT_SITE_ROOM_PROPOSALS,
  MAX_SITE_ROOM_OPERATIONS,
  riversideRoomAuthorityPolicy,
  siteRoomStateExceedsCapacity,
  siteRoomStateExceedsMutationCapacity,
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
          readonly plan: { readonly title: string };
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
  const requested = await engine.requestReview({
    actorId: "codex-planning-agent",
    expectedWorldRevision: 12,
    expectedPlanRevision: planRevision,
    occurredAt: "2026-08-26T08:03:01.000Z",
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
      reviewRequestCount: 0,
      approvalCount: 0,
      briefingCount: 0,
      activityCount: 512,
    };
    expect(siteRoomStateExceedsCapacity(stamp)).toBe(false);
    expect(siteRoomStateExceedsCapacity({ ...stamp, activityCount: 513 })).toBe(true);
  });

  it("keeps state-history headroom for superintendent decisions", () => {
    const saturatedAgentStamp = {
      worldRevision: 12,
      planRevision: 100,
      worldHistoryLength: 1,
      planHistoryLength: 97,
      proposalCount: 96,
      rehearsalCount: 1,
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

    for (const route of ["human/world-events", "human/approvals", "human/undo"] as const) {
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

  it("bounds stored operations and does not retain malformed idempotency keys", async () => {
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
      state.storage.sql.exec(
        `WITH RECURSIVE sequence(value) AS (
           SELECT 1
           UNION ALL
           SELECT value + 1 FROM sequence WHERE value < ?
         )
         INSERT INTO site_room_operations
           (operation_id, route, payload_hash, response_status, response_json, created_at)
         SELECT printf('quota-operation-%04d', value), 'create_pour_proposal',
                printf('%064d', value), 409, '{}', datetime('now')
         FROM sequence`,
        MAX_SITE_ROOM_OPERATIONS,
      );
    });

    const blocked = await post(
      roomId,
      "proposals/create",
      gateBProposal("agent-capacity-blocked-0001"),
    );
    expect(blocked.status).toBe(429);
    await expect(blocked.json()).resolves.toMatchObject({
      ok: false,
      error_code: "room_capacity_reached",
      operation_id: "agent-capacity-blocked-0001",
    });
    await expect(fullContext(roomId)).resolves.toMatchObject({
      context: { world_revision: 12, plan_revision: 4 },
    });
  });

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
           (operation_id, route, payload_hash, response_status, response_json, created_at)
         SELECT printf('agent-reserve-%04d', value), 'run_pour_rehearsal',
                printf('%064d', value), 200, '{}', datetime('now')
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
    await runInDurableObject(env.SITE_ROOMS.getByName(roomId), (instance, state) => {
      void instance;
      state.storage.sql.exec(
        "UPDATE site_room_state SET state_json = ?, updated_at = ? WHERE singleton = 1",
        JSON.stringify(saturated.state),
        "2026-08-26T08:03:01.000Z",
      );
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
      "Gate A north-in, south-out sequence",
    );
    expect(revisedContext.context.active_proposal?.proposal.plan.title).toBe(
      "Gate A north-in, south-out sequence",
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
