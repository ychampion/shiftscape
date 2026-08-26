import { env } from "cloudflare:workers";
import { evictDurableObject, reset, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import { isRoomContext, type RoomContext } from "../../src/api/contracts.js";
import { cedarPointInitialPlan } from "../../src/demo/cedarPoint.js";

const origin = "http://example.com";

afterEach(async () => {
  await reset();
});

function request(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(`${origin}${path}`, init);
}

function post(roomId: string, route: string, body: object, requestOrigin = origin) {
  return request(`/api/rooms/${roomId}/${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: requestOrigin,
    },
    body: JSON.stringify(body),
  });
}

async function context(roomId: string): Promise<RoomContext> {
  const response = await request(`/api/rooms/${roomId}/context`);
  expect(response.status).toBe(200);
  const payload: unknown = await response.json();
  expect(isRoomContext(payload)).toBe(true);
  if (!isRoomContext(payload)) throw new Error("Expected a valid room context response.");
  return payload;
}

async function storedState(roomId: string) {
  const stub = env.SHIFT_ROOMS.getByName(roomId);
  return runInDurableObject(stub, (instance, state) => {
    void instance;
    return state.storage.sql
      .exec<{
        readonly [key: string]: SqlStorageValue;
        readonly state_json: string;
        readonly updated_at: string;
      }>("SELECT state_json, updated_at FROM room_state WHERE singleton = 1")
      .one();
  });
}

function closeDock3Body(operationId: string, expectedWorldRevision = 1) {
  return {
    operation_id: operationId,
    expected_world_revision: expectedWorldRevision,
    expected_plan_revision: 1,
  };
}

function cedarPointProposal() {
  return {
    plan_id: cedarPointInitialPlan.id,
    title: cedarPointInitialPlan.title,
    objective: cedarPointInitialPlan.objective,
    tasks: cedarPointInitialPlan.tasks.map((task) => ({
      task_id: task.id,
      title: task.title,
      start_at: task.startAt,
      end_at: task.endAt,
      ...(task.zoneId === undefined ? {} : { zone_id: task.zoneId }),
      assignee_ids: task.assigneeIds,
      asset_ids: task.assetIds,
      required_skills: task.requiredSkills,
      required_checkpoint_ids: task.requiredCheckpointIds,
      depends_on_task_ids: task.dependsOnTaskIds,
      ...(task.demandId === undefined ? {} : { demand_id: task.demandId }),
      ...(task.quantity === undefined ? {} : { quantity: task.quantity }),
    })),
    assumptions: cedarPointInitialPlan.assumptions.map((assumption) => ({
      assumption_id: assumption.id,
      text: assumption.text,
      critical: assumption.critical,
    })),
    checkpoints: cedarPointInitialPlan.checkpoints.map((checkpoint) => ({
      checkpoint_id: checkpoint.id,
      label: checkpoint.label,
    })),
  };
}

function proposalTask(proposal: ReturnType<typeof cedarPointProposal>, taskId: string) {
  const task = proposal.tasks.find((candidate) => candidate.task_id === taskId);
  if (!task) throw new Error(`Expected proposal task ${taskId}.`);
  return task;
}

function proposalAssumption(proposal: ReturnType<typeof cedarPointProposal>, assumptionId: string) {
  const assumption = proposal.assumptions.find(
    (candidate) => candidate.assumption_id === assumptionId,
  );
  if (!assumption) throw new Error(`Expected proposal assumption ${assumptionId}.`);
  return assumption;
}

describe("shift room worker", () => {
  it("lazily seeds a room and returns compact current context", async () => {
    await expect(context("cedar-point")).resolves.toMatchObject({
      ok: true,
      room_id: "cedar-point",
      world_revision: 1,
      plan_revision: 1,
      plan_world_revision: 1,
      rehearsal_policy: {
        id: "cedar-point-baseline-policy",
        version: 1,
        scenario: { id: "cedar-point-baseline" },
      },
    });
  });

  it("returns same-origin security headers without enabling CORS", async () => {
    const response = await request("/api/rooms/security-headers/context");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  it("persists the exact baseline rehearsal required for approval and briefing", async () => {
    const roomId = "approval-room";
    const revised = await post(roomId, "plan/revise", {
      operation_id: "approval-revise-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Move the overlapping staging task to Forklift 9.",
      changes: [
        {
          kind: "upsert_task",
          task: {
            task_id: "stage-dock-3",
            title: "Stage second outbound wave at Dock 3",
            start_at: "2026-09-15T22:40:00-04:00",
            end_at: "2026-09-15T23:20:00-04:00",
            zone_id: "dock-3",
            assignee_ids: ["staff-03"],
            asset_ids: ["forklift-9"],
            required_skills: ["forklift"],
            required_checkpoint_ids: [],
            depends_on_task_ids: [],
          },
        },
      ],
    });
    expect(revised.status).toBe(200);

    const verified = await post(roomId, "human/assumptions/verify", {
      operation_id: "approval-verify-0001",
      expected_world_revision: 1,
      expected_plan_revision: 2,
      assumption_id: "replacement-kit-on-site",
      evidence: "Dana scanned the B-17 belt and splice kit in the maintenance cage.",
    });
    expect(verified.status).toBe(200);

    const ready = await context(roomId);
    expect(ready).toMatchObject({
      plan_revision: 3,
      assessment: {
        status: "rehearsal_required",
        rehearsal_failure_reason: "missing",
      },
    });

    const missingRehearsal = await post(roomId, "approval-requests/request", {
      operation_id: "approval-too-early-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      plan_digest: ready.plan_digest,
    });
    expect(missingRehearsal.status).toBe(428);
    expect(await missingRehearsal.json()).toMatchObject({
      ok: false,
      error: { code: "rehearsal_required", reason: "missing" },
    });

    const whatIf = await post(roomId, "simulations/run", {
      operation_id: "approval-what-if-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      scenario: {
        scenario_id: ready.rehearsal_policy.scenario.id,
        name: ready.rehearsal_policy.scenario.name,
        disruptions: [],
      },
      seed: ready.rehearsal_policy.seed + 1,
    });
    expect(whatIf.status).toBe(200);
    expect(await whatIf.json()).toMatchObject({
      ok: true,
      result: { baseline_eligible: false },
      context: {
        assessment: { status: "rehearsal_required", rehearsal_failure_reason: "missing" },
        latest_rehearsal_artifact: { baseline_eligible: false },
      },
    });

    const rejectedRehearsal = await post(roomId, "approval-requests/request", {
      operation_id: "approval-after-what-if-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      plan_digest: ready.plan_digest,
    });
    expect(rejectedRehearsal.status).toBe(428);
    expect(await rejectedRehearsal.json()).toMatchObject({
      ok: false,
      error: { code: "rehearsal_required", reason: "missing" },
    });

    await evictDurableObject(env.SHIFT_ROOMS.getByName(roomId));
    await expect(context(roomId)).resolves.toMatchObject({
      latest_rehearsal_artifact: { baseline_eligible: false },
    });

    const baseline = await post(roomId, "simulations/run", {
      operation_id: "approval-baseline-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      scenario: {
        scenario_id: ready.rehearsal_policy.scenario.id,
        name: ready.rehearsal_policy.scenario.name,
        disruptions: [],
      },
      seed: ready.rehearsal_policy.seed,
    });
    expect(baseline.status).toBe(200);
    const baselineBody = await baseline.json<{
      result: { id: string; baseline_eligible: boolean; result_digest: string };
    }>();
    expect(baselineBody.result).toMatchObject({
      id: "rehearsal-artifact-2",
      baseline_eligible: true,
    });
    expect(baselineBody.result.result_digest).toMatch(/^[a-f0-9]{64}$/);

    const requested = await post(roomId, "approval-requests/request", {
      operation_id: "approval-request-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      plan_digest: ready.plan_digest,
    });
    expect(requested.status).toBe(200);
    const requestBody = await requested.json<{
      result: { id: string; rehearsal_artifact_id: string };
    }>();
    expect(requestBody.result).toMatchObject({
      id: "approval-request-1",
      rehearsal_artifact_id: baselineBody.result.id,
    });

    const wrongFingerprint = await post(roomId, "human/approvals/grant", {
      operation_id: "approval-wrong-digest-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      request_id: requestBody.result.id,
      plan_digest: "0".repeat(64),
    });
    expect(wrongFingerprint.status).toBe(409);
    expect(await wrongFingerprint.json()).toMatchObject({
      ok: false,
      error: { code: "plan_digest_mismatch" },
    });

    const granted = await post(roomId, "human/approvals/grant", {
      operation_id: "approval-grant-0001",
      expected_world_revision: 1,
      expected_plan_revision: 3,
      request_id: requestBody.result.id,
      plan_digest: ready.plan_digest,
      note: "Approved after reviewing the persisted baseline rehearsal.",
    });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({
      ok: true,
      result: {
        rehearsal_artifact_id: baselineBody.result.id,
        approved_by: { id: "human-dana-cole", kind: "human" },
      },
      context: { assessment: { status: "approved" } },
    });

    const briefing = await post(roomId, "briefing/read", {
      expected_world_revision: 1,
      expected_plan_revision: 3,
      format: "structured",
    });
    expect(briefing.status).toBe(200);
    expect(await briefing.json()).toMatchObject({
      ok: true,
      result: {
        fingerprint: { world_revision: 1, plan_revision: 3, plan_digest: ready.plan_digest },
        approval: expect.stringContaining(baselineBody.result.id),
      },
    });
  });

  it("persists a successful condition change across Durable Object eviction", async () => {
    const response = await post(
      "persistent-room",
      "demo/dock-3/close",
      closeDock3Body("persist-0001"),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      context: { world_revision: 2, plan_revision: 1 },
    });

    await evictDurableObject(env.SHIFT_ROOMS.getByName("persistent-room"));

    await expect(context("persistent-room")).resolves.toMatchObject({
      world_revision: 2,
      plan_revision: 1,
      plan_world_revision: 1,
      assessment: { status: "stale" },
    });
  });

  it("performs zero EngineState writes for stale mutations", async () => {
    await context("stale-room");
    const before = await storedState("stale-room");

    const response = await post(
      "stale-room",
      "demo/dock-3/close",
      closeDock3Body("stale-0001", 99),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "revision_conflict", resource: "world", actual: 1 },
    });

    const after = await storedState("stale-room");
    expect(after).toEqual(before);
  });

  it("serializes concurrent mutations across hashing, hydration, and persistence", async () => {
    const [first, second] = await Promise.all([
      post("serialized-room", "demo/dock-3/close", closeDock3Body("serialized-0001")),
      post("serialized-room", "demo/dock-3/close", closeDock3Body("serialized-0002")),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    await expect(context("serialized-room")).resolves.toMatchObject({
      world_revision: 2,
      plan_revision: 1,
    });
  });

  it("replays exact idempotent responses and rejects payload mismatches", async () => {
    const body = closeDock3Body("replay-0001");
    const first = await post("replay-room", "demo/dock-3/close", body);
    const firstText = await first.text();
    const replayed = await post("replay-room", "demo/dock-3/close", body);

    expect(replayed.status).toBe(first.status);
    expect(await replayed.text()).toBe(firstText);

    const mismatch = await post("replay-room", "demo/dock-3/close", {
      ...body,
      expected_world_revision: 2,
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      ok: false,
      error: { code: "idempotency_conflict" },
    });
    await expect(context("replay-room")).resolves.toMatchObject({ world_revision: 2 });
  });

  it("keeps historical idempotency records across reset", async () => {
    const oldBody = closeDock3Body("before-reset-0001");
    const oldResponse = await post("reset-room", "demo/dock-3/close", oldBody);
    expect(oldResponse.status).toBe(200);

    const resetResponse = await post("reset-room", "human/reset", {
      operation_id: "reset-room-0001",
      expected_world_revision: 2,
      expected_plan_revision: 1,
    });
    expect(resetResponse.status).toBe(200);
    await expect(context("reset-room")).resolves.toMatchObject({ world_revision: 1 });

    const delayedRetry = await post("reset-room", "demo/dock-3/close", oldBody);
    expect(delayedRetry.status).toBe(200);
    await expect(context("reset-room")).resolves.toMatchObject({ world_revision: 1 });
  });

  it("derives authority server-side and rejects actor or timestamp spoofing", async () => {
    const spoofed = await post("authority-room", "demo/dock-3/close", {
      ...closeDock3Body("spoofed-0001"),
      actor: { id: "attacker", name: "Attacker", kind: "human" },
      kind: "human",
      occurred_at: "2020-01-01T00:00:00Z",
    });
    expect(spoofed.status).toBe(400);
    expect(await spoofed.json()).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(context("authority-room")).resolves.toMatchObject({ world_revision: 1 });
  });

  it("rejects incomplete demand allocations as structured validation failures", async () => {
    await context("quantity-room");
    const before = await storedState("quantity-room");
    const baseTask = {
      task_id: "quantity-contract-task",
      title: "Exercise the demand allocation boundary",
      start_at: "2026-09-15T22:00:00-04:00",
      end_at: "2026-09-15T22:30:00-04:00",
      assignee_ids: [],
      asset_ids: [],
      required_skills: [],
      required_checkpoint_ids: [],
      depends_on_task_ids: [],
    };

    const quantityOnly = await post("quantity-room", "plan/revise", {
      operation_id: "quantity-only-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Exercise quantity validation.",
      changes: [{ kind: "upsert_task", task: { ...baseTask, quantity: 4 } }],
    });
    expect(quantityOnly.status).toBe(400);
    expect(await quantityOnly.json()).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
        issues: [{ path: ["changes", 0, "task", "demand_id"] }],
      },
    });

    const demandOnly = await post("quantity-room", "plan/revise", {
      operation_id: "demand-only-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Exercise demand validation.",
      changes: [{ kind: "upsert_task", task: { ...baseTask, demand_id: "outbound-48" } }],
    });
    expect(demandOnly.status).toBe(400);
    expect(await demandOnly.json()).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
        issues: [{ path: ["changes", 0, "task", "quantity"] }],
      },
    });

    const invalidMappedTask = await post("quantity-room", "plan/revise", {
      operation_id: "invalid-mapped-task-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Exercise adapter validation.",
      changes: [
        {
          kind: "upsert_task",
          task: {
            ...baseTask,
            start_at: "2026-09-15T22:30:00-04:00",
            end_at: "2026-09-15T22:00:00-04:00",
          },
        },
      ],
    });
    expect(invalidMappedTask.status).toBe(400);
    expect(await invalidMappedTask.json()).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });

    expect(await storedState("quantity-room")).toEqual(before);
  });

  it("rejects agent attempts to weaken server-owned safety obligations without decision writes", async () => {
    const roomId = "protected-obligations-room";
    await context(roomId);
    const before = await storedState(roomId);
    const proposal = cedarPointProposal();

    const omitted = await post(roomId, "plan/propose", {
      operation_id: "protected-propose-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Attempt a proposal without the mandatory maintenance obligations.",
      plan: {
        ...proposal,
        tasks: proposal.tasks.filter((task) => !task.required_checkpoint_ids.length),
        assumptions: [],
        checkpoints: [],
      },
    });
    expect(omitted.status).toBe(422);
    expect(await omitted.json()).toMatchObject({
      ok: false,
      error: {
        code: "protected_obligation_violation",
        violations: expect.arrayContaining([
          {
            kind: "critical_assumption",
            assumption_id: "replacement-kit-on-site",
            issue: "missing",
          },
          {
            kind: "checkpoint",
            checkpoint_id: "maintenance-safety-brief",
            issue: "missing",
          },
          { kind: "task", task_id: "replace-b17", issue: "missing" },
        ]),
      },
      context: { world_revision: 1, plan_revision: 1 },
    });
    expect(await storedState(roomId)).toEqual(before);

    const removed = await post(roomId, "plan/revise", {
      operation_id: "protected-revise-remove-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Attempt to remove the protected assumption and checkpoint relationship.",
      changes: [
        { kind: "remove_assumption", assumption_id: "replacement-kit-on-site" },
        { kind: "remove_checkpoint", checkpoint_id: "maintenance-safety-brief" },
        { kind: "remove_task", task_id: "replace-b17" },
      ],
    });
    expect(removed.status).toBe(422);
    expect(await removed.json()).toMatchObject({
      ok: false,
      error: {
        code: "protected_obligation_violation",
        violations: expect.arrayContaining([
          {
            kind: "critical_assumption",
            assumption_id: "replacement-kit-on-site",
            issue: "missing",
          },
          {
            kind: "checkpoint",
            checkpoint_id: "maintenance-safety-brief",
            issue: "missing",
          },
          { kind: "task", task_id: "replace-b17", issue: "missing" },
        ]),
      },
      context: { world_revision: 1, plan_revision: 1 },
    });
    expect(await storedState(roomId)).toEqual(before);

    const demoted = await post(roomId, "plan/revise", {
      operation_id: "protected-revise-demote-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Attempt to demote the replacement-kit assumption.",
      changes: [
        {
          kind: "upsert_assumption",
          assumption: {
            assumption_id: "replacement-kit-on-site",
            text: proposalAssumption(proposal, "replacement-kit-on-site").text,
            critical: false,
          },
        },
      ],
    });
    expect(demoted.status).toBe(422);
    expect(await demoted.json()).toMatchObject({
      ok: false,
      error: {
        code: "protected_obligation_violation",
        violations: [
          {
            kind: "critical_assumption",
            assumption_id: "replacement-kit-on-site",
            issue: "demoted",
          },
        ],
      },
      context: { world_revision: 1, plan_revision: 1 },
    });
    expect(await storedState(roomId)).toEqual(before);

    const semanticBypasses = [
      {
        operationId: "protected-revise-assumption-text-0001",
        reason: "Attempt to replace the required assumption with an unrelated claim.",
        changes: [
          {
            kind: "upsert_assumption",
            assumption: {
              assumption_id: "replacement-kit-on-site",
              text: "The break-room coffee order is ready.",
              critical: true,
            },
          },
        ],
        expectedViolation: {
          kind: "critical_assumption",
          assumption_id: "replacement-kit-on-site",
          issue: "modified",
          field: "text",
        },
      },
      {
        operationId: "protected-revise-checkpoint-label-0001",
        reason: "Attempt to relabel the required safety checkpoint.",
        changes: [
          {
            kind: "upsert_checkpoint",
            checkpoint: {
              checkpoint_id: "maintenance-safety-brief",
              label: "Coffee station checked",
            },
          },
        ],
        expectedViolation: {
          kind: "checkpoint",
          checkpoint_id: "maintenance-safety-brief",
          issue: "modified",
          field: "label",
        },
      },
      {
        operationId: "protected-revise-task-zone-0001",
        reason: "Attempt to move protected maintenance work out of the sorter bay.",
        changes: [
          {
            kind: "upsert_task",
            task: { ...proposalTask(proposal, "replace-b17"), zone_id: "dock-2" },
          },
        ],
        expectedViolation: {
          kind: "task",
          task_id: "replace-b17",
          issue: "modified",
          field: "zone_id",
        },
      },
      {
        operationId: "protected-revise-task-asset-0001",
        reason: "Attempt to detach the protected maintenance task from sorter B-17.",
        changes: [
          {
            kind: "upsert_task",
            task: { ...proposalTask(proposal, "replace-b17"), asset_ids: [] },
          },
        ],
        expectedViolation: {
          kind: "task_relationship",
          task_id: "replace-b17",
          relationship: "asset",
          required_value: "sorter-b17",
          issue: "relationship_missing",
        },
      },
      {
        operationId: "protected-revise-task-skill-0001",
        reason: "Attempt to remove the required maintenance skill.",
        changes: [
          {
            kind: "upsert_task",
            task: { ...proposalTask(proposal, "replace-b17"), required_skills: [] },
          },
        ],
        expectedViolation: {
          kind: "task_relationship",
          task_id: "replace-b17",
          relationship: "skill",
          required_value: "maintenance-electrical",
          issue: "relationship_missing",
        },
      },
      {
        operationId: "protected-revise-task-dependency-0001",
        reason: "Attempt to bypass the lockout dependency.",
        changes: [
          {
            kind: "upsert_task",
            task: { ...proposalTask(proposal, "replace-b17"), depends_on_task_ids: [] },
          },
        ],
        expectedViolation: {
          kind: "task_relationship",
          task_id: "replace-b17",
          relationship: "dependency",
          required_value: "lockout-b17",
          issue: "relationship_missing",
        },
      },
      {
        operationId: "protected-revise-task-checkpoint-0001",
        reason: "Attempt to detach the replacement task from the safety brief.",
        changes: [
          {
            kind: "upsert_task",
            task: {
              ...proposalTask(proposal, "replace-b17"),
              required_checkpoint_ids: [],
            },
          },
        ],
        expectedViolation: {
          kind: "task_relationship",
          task_id: "replace-b17",
          relationship: "checkpoint",
          required_value: "maintenance-safety-brief",
          issue: "relationship_missing",
        },
      },
    ] as const;

    for (const bypass of semanticBypasses) {
      const rejected = await post(roomId, "plan/revise", {
        operation_id: bypass.operationId,
        expected_world_revision: 1,
        expected_plan_revision: 1,
        reason: bypass.reason,
        changes: bypass.changes,
      });
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({
        ok: false,
        error: {
          code: "protected_obligation_violation",
          violations: [bypass.expectedViolation],
        },
        context: { world_revision: 1, plan_revision: 1 },
      });
      expect(await storedState(roomId)).toEqual(before);
    }

    const safeRevision = await post(roomId, "plan/revise", {
      operation_id: "protected-safe-revise-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Resolve the forklift overlap while retaining safety obligations.",
      changes: [
        {
          kind: "upsert_task",
          task: {
            ...proposalTask(proposal, "stage-dock-3"),
            title: "Stage second outbound wave at Dock 5",
            zone_id: "dock-5",
            assignee_ids: ["staff-05"],
            asset_ids: ["forklift-9"],
          },
        },
        {
          kind: "upsert_task",
          task: {
            ...proposalTask(proposal, "dispatch-dock-3"),
            title: "Dispatch rerouted 16 pallets from Dock 5",
            zone_id: "dock-5",
          },
        },
      ],
    });
    expect(safeRevision.status).toBe(200);
    expect(await safeRevision.json()).toMatchObject({
      ok: true,
      context: { world_revision: 1, plan_revision: 2 },
    });
  });

  it("attributes the human undo route to the server-derived supervisor", async () => {
    const revised = await post("human-undo-room", "plan/revise", {
      operation_id: "agent-revise-0001",
      expected_world_revision: 1,
      expected_plan_revision: 1,
      reason: "Move the overlapping staging task to Forklift 9.",
      changes: [
        {
          kind: "upsert_task",
          task: {
            ...proposalTask(cedarPointProposal(), "stage-dock-3"),
            asset_ids: ["forklift-9"],
          },
        },
      ],
    });
    expect(revised.status).toBe(200);
    const revisedBody = await revised.json<{
      context: { latest_reversible_change: { activity_id: string } };
    }>();

    const undone = await post("human-undo-room", "human/plan/undo", {
      operation_id: "human-undo-0001",
      expected_world_revision: 1,
      expected_plan_revision: 2,
      target_change_id: revisedBody.context.latest_reversible_change.activity_id,
      reason: "Restore the prior planning baseline after supervisor review.",
    });

    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({
      ok: true,
      context: {
        plan_revision: 3,
        activity: [
          {},
          {},
          {
            type: "undo_applied",
            actor: {
              id: "human-dana-cole",
              name: "Dana Cole",
              kind: "human",
            },
          },
        ],
      },
    });
  });

  it("isolates room state and rejects a body-supplied room identity", async () => {
    const closed = await post("room-alpha", "demo/dock-3/close", closeDock3Body("isolate-0001"));
    expect(closed.status).toBe(200);

    await expect(context("room-alpha")).resolves.toMatchObject({ world_revision: 2 });
    await expect(context("room-beta")).resolves.toMatchObject({ world_revision: 1 });

    const spoofedRoom = await post("room-beta", "demo/dock-3/close", {
      ...closeDock3Body("isolate-0002"),
      room_id: "room-alpha",
    });
    expect(spoofedRoom.status).toBe(400);
    await expect(context("room-beta")).resolves.toMatchObject({ world_revision: 1 });
  });

  it("keeps verification and approval off the agent route surface", async () => {
    for (const route of ["assumptions/verify", "checkpoints/complete", "approvals/grant"]) {
      const response = await post("agent-boundary", route, closeDock3Body("agent-0001"));
      expect(response.status).toBe(404);
    }
  });

  it("rejects absent or cross-origin mutation origins", async () => {
    const noOrigin = await request("/api/rooms/origin-room/demo/dock-3/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(closeDock3Body("origin-0001")),
    });
    expect(noOrigin.status).toBe(403);

    const crossOrigin = await post(
      "origin-room",
      "demo/dock-3/close",
      closeDock3Body("origin-0002"),
      "https://attacker.example",
    );
    expect(crossOrigin.status).toBe(403);
    await expect(context("origin-room")).resolves.toMatchObject({ world_revision: 1 });
  });

  it("enforces JSON content type and the actual 64 KiB body limit", async () => {
    const wrongType = await request("/api/rooms/body-room/demo/dock-3/close", {
      method: "POST",
      headers: { Origin: origin },
      body: JSON.stringify(closeDock3Body("body-0001")),
    });
    expect(wrongType.status).toBe(415);

    const oversized = await request("/api/rooms/body-room/demo/dock-3/close", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        ...closeDock3Body("body-0002"),
        padding: "x".repeat(65_536),
      }),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({
      ok: false,
      error: { code: "request_body_too_large", maximum_bytes: 65_536 },
    });
  });

  it("broadcasts only after a persisted successful mutation", async () => {
    const streamResponse = await request("/api/rooms/stream-room/stream", {
      headers: { Origin: origin, Upgrade: "websocket" },
    });
    expect(streamResponse.status).toBe(101);
    const webSocket = streamResponse.webSocket;
    if (!webSocket) throw new Error("Expected a WebSocket upgrade response.");
    webSocket.accept();

    const message = new Promise<string>((resolve) => {
      webSocket.addEventListener("message", (event) => resolve(String(event.data)), {
        once: true,
      });
    });
    const response = await post("stream-room", "demo/dock-3/close", closeDock3Body("stream-0001"));
    expect(response.status).toBe(200);
    await expect(message).resolves.toBe(
      JSON.stringify({
        type: "room_changed",
        world_revision: 2,
        plan_revision: 1,
        operation_id: "stream-0001",
      }),
    );
    const closed = new Promise<void>((resolve) => {
      webSocket.addEventListener("close", () => resolve(), { once: true });
    });
    webSocket.close(1000, "test complete");
    await closed;
  });
});
