import { describe, expect, it } from "vitest";

import evalCasesJson from "../../evals/shiftscape.json";
import { cedarPointInitialPlan, cedarPointWorld } from "../demo/cedarPoint";
import { describeProtectedTaskObligations } from "../domain/protected-obligations";
import { isRoomContext, isShiftApiFailure, isShiftApiResponse } from "../api/contracts";
import { SHIFT_TOOL_METADATA, SHIFT_TOOL_NAMES } from "./register-shift-tools";
import { toJsonValue } from "../../worker/json";

interface ExpectedCall {
  readonly functionName: string;
  readonly arguments: object;
  readonly mockOutput: Readonly<Record<string, unknown>>;
  readonly result: object;
}

interface EvalCase {
  readonly name: string;
  readonly messages: readonly {
    readonly role: "user";
    readonly type: "message";
    readonly content: string;
  }[];
  readonly expectedCall: readonly ExpectedCall[];
}

const evalCases = evalCasesJson as readonly EvalCase[];
const expectedCalls = evalCases.flatMap((testCase) => testCase.expectedCall);
const mutationToolNames = new Set([
  "propose_shift_plan",
  "revise_shift_plan",
  "attach_shift_evidence",
  "run_shift_simulation",
  "request_shift_approval",
  "undo_last_plan_change",
]);
const cedarPointTaskIds = [
  "dispatch-dock-2",
  "dispatch-dock-3",
  "dispatch-dock-5",
  "lockout-b17",
  "replace-b17",
  "stage-dock-2",
  "stage-dock-3",
  "validate-b17",
] as const;
const canonicalProtectedTaskObligations = toJsonValue(
  describeProtectedTaskObligations(cedarPointInitialPlan, cedarPointWorld),
);

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function callsFor(functionName: string): readonly ExpectedCall[] {
  return expectedCalls.filter((expected) => expected.functionName === functionName);
}

function expectExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  const record = asRecord(value, label);
  expect(Object.keys(record).sort(), label).toEqual([...keys].sort());
  return record;
}

function expectActor(value: unknown, label: string): void {
  const actor = expectExactKeys(value, ["id", "name", "kind"], label);
  expect(actor.id, label).toEqual(expect.any(String));
  expect(actor.name, label).toEqual(expect.any(String));
  expect(["human", "agent", "system"], label).toContain(actor.kind);
}

function expectConflict(value: unknown, label: string): void {
  const conflict = expectExactKeys(
    value,
    ["id", "code", "severity", "message", "task_ids", "resource_ids"],
    label,
  );
  expect(conflict.severity, label).toBe("blocking");
  expect(conflict.task_ids, label).toEqual(expect.any(Array));
  expect(conflict.resource_ids, label).toEqual(expect.any(Array));
}

function expectAssumption(value: unknown, label: string): void {
  const assumption = asRecord(value, label);
  const expectedKeys = ["id", "text", "critical", "status", "evidence"];
  if (assumption.status === "verified") expectedKeys.push("verification");
  expect(Object.keys(assumption).sort(), label).toEqual(expectedKeys.sort());
  expect(assumption.id, label).toEqual(expect.any(String));
  expect(assumption.text, label).toEqual(expect.any(String));
  expect(assumption.critical, label).toEqual(expect.any(Boolean));
  expect(["unverified", "verified"], label).toContain(assumption.status);
  expect(assumption.evidence, label).toEqual(expect.any(Array));
  for (const [index, evidenceValue] of (assumption.evidence as readonly unknown[]).entries()) {
    const evidence = asRecord(evidenceValue, `${label} evidence ${index}`);
    const evidenceKeys = ["id", "summary", "attached_at", "attached_by"];
    if (evidence.source_uri !== undefined) evidenceKeys.push("source_uri");
    expect(Object.keys(evidence).sort(), `${label} evidence ${index}`).toEqual(evidenceKeys.sort());
    expect(evidence, `${label} evidence ${index}`).toMatchObject({
      id: expect.any(String),
      summary: expect.any(String),
      attached_at: expect.any(String),
    });
    expectActor(evidence.attached_by, `${label} evidence ${index} attached_by`);
  }
  if (assumption.status === "verified") {
    const verification = expectExactKeys(
      assumption.verification,
      ["verified_at", "verified_by", "evidence"],
      `${label} verification`,
    );
    expectActor(verification.verified_by, `${label} verification verified_by`);
    expect(asRecord(verification.verified_by, label).kind, label).toBe("human");
  }
}

function expectProtectedTaskObligations(value: unknown, label: string): void {
  expect(value, label).toEqual(expect.any(Array));
  const obligations = value as readonly unknown[];
  expect(obligations, label).toHaveLength(cedarPointTaskIds.length);
  const taskIds = new Set<string>();

  for (const [index, obligationValue] of obligations.entries()) {
    const obligation = asRecord(obligationValue, `${label} obligation ${index}`);
    const expectedKeys = [
      "task_id",
      "baseline_title",
      "reasons",
      "minimum_duration_minutes",
      "allowed_zone_ids",
      "colocated_with_task_ids",
      "required_asset_kinds",
      "required_skills",
      "required_checkpoint_ids",
      "depends_on_task_ids",
      "requires_zone",
      "requires_assignee",
    ];
    if (obligation.minimum_quantity !== undefined) expectedKeys.push("minimum_quantity");
    expect(Object.keys(obligation).sort(), `${label} obligation ${index} keys`).toEqual(
      expectedKeys.sort(),
    );
    expect(obligation).toMatchObject({
      task_id: expect.any(String),
      baseline_title: expect.any(String),
      reasons: expect.any(Array),
      minimum_duration_minutes: expect.any(Number),
      allowed_zone_ids: expect.any(Array),
      colocated_with_task_ids: expect.any(Array),
      required_asset_kinds: expect.any(Array),
      required_skills: expect.any(Array),
      required_checkpoint_ids: expect.any(Array),
      depends_on_task_ids: expect.any(Array),
      requires_zone: expect.any(Boolean),
      requires_assignee: expect.any(Boolean),
    });
    expect(obligation.minimum_duration_minutes).toBeGreaterThan(0);
    expect(obligation.allowed_zone_ids).not.toHaveLength(0);
    expect(
      (obligation.reasons as readonly unknown[]).every((reason) =>
        ["safety", "demand", "dependency"].includes(String(reason)),
      ),
      `${label} obligation ${index} reasons`,
    ).toBe(true);
    for (const field of [
      "allowed_zone_ids",
      "colocated_with_task_ids",
      "required_asset_kinds",
      "required_skills",
      "required_checkpoint_ids",
      "depends_on_task_ids",
    ] as const) {
      expect(
        (obligation[field] as readonly unknown[]).every((item) => typeof item === "string"),
        `${label} obligation ${index} ${field}`,
      ).toBe(true);
    }
    taskIds.add(String(obligation.task_id));
  }

  expect([...taskIds].sort(), `${label} task identities`).toEqual(cedarPointTaskIds);
  expect(obligations, `${label} canonical server policy`).toEqual(
    canonicalProtectedTaskObligations,
  );
}

function expectApprovalRequest(value: unknown, label: string): void {
  const request = expectExactKeys(
    value,
    [
      "id",
      "world_revision",
      "plan_revision",
      "plan_digest",
      "rehearsal_artifact_id",
      "requested_at",
      "requested_by",
      "note",
    ],
    label,
  );
  expect(request.plan_digest, label).toMatch(/^[a-f0-9]{64}$/);
  expectActor(request.requested_by, `${label} requested_by`);
}

function expectApprovalArtifact(value: unknown, label: string): void {
  const approval = expectExactKeys(
    value,
    [
      "id",
      "request_id",
      "world_revision",
      "plan_revision",
      "plan_digest",
      "rehearsal_artifact_id",
      "approved_at",
      "approved_by",
      "note",
    ],
    label,
  );
  expect(approval.plan_digest, label).toMatch(/^[a-f0-9]{64}$/);
  expectActor(approval.approved_by, `${label} approved_by`);
  expect(asRecord(approval.approved_by, label).kind, label).toBe("human");
}

function expectPlanRevision(value: unknown, label: string): void {
  const plan = expectExactKeys(
    value,
    ["revision", "world_revision", "snapshot", "created_at", "created_by", "reason"],
    label,
  );
  expect(plan.revision, label).toEqual(expect.any(Number));
  expect(plan.world_revision, label).toEqual(expect.any(Number));
  expect(plan.created_at, label).toEqual(expect.any(String));
  expectActor(plan.created_by, `${label} created_by`);

  const snapshot = expectExactKeys(
    plan.snapshot,
    ["id", "title", "objective", "tasks", "assumptions", "checkpoints"],
    `${label} snapshot`,
  );
  expect(snapshot.tasks, label).toEqual(expect.any(Array));
  expect(snapshot.tasks, label).toHaveLength(cedarPointTaskIds.length);
  const taskIds = new Set<string>();
  for (const [index, taskValue] of (snapshot.tasks as readonly unknown[]).entries()) {
    const task = asRecord(taskValue, `${label} task ${index}`);
    const allowedTaskKeys = new Set([
      "id",
      "title",
      "start_at",
      "end_at",
      "zone_id",
      "assignee_ids",
      "asset_ids",
      "required_skills",
      "required_checkpoint_ids",
      "depends_on_task_ids",
      "demand_id",
      "quantity",
    ]);
    expect(
      Object.keys(task).every((key) => allowedTaskKeys.has(key)),
      `${label} task ${index} keys`,
    ).toBe(true);
    expect(task, `${label} task ${index}`).toMatchObject({
      id: expect.any(String),
      title: expect.any(String),
      start_at: expect.any(String),
      end_at: expect.any(String),
      assignee_ids: expect.any(Array),
      asset_ids: expect.any(Array),
      required_skills: expect.any(Array),
      required_checkpoint_ids: expect.any(Array),
      depends_on_task_ids: expect.any(Array),
    });
    expect(task, `${label} task ${index}`).not.toHaveProperty("task_id");
    taskIds.add(String(task.id));
  }
  expect([...taskIds].sort(), `${label} task identities`).toEqual(cedarPointTaskIds);
  expect(snapshot.assumptions, label).toEqual(expect.any(Array));
  for (const [index, assumptionValue] of (snapshot.assumptions as readonly unknown[]).entries()) {
    expectAssumption(assumptionValue, `${label} assumption ${index}`);
  }
  expect(snapshot.checkpoints, label).toEqual(expect.any(Array));
  for (const [index, checkpointValue] of (snapshot.checkpoints as readonly unknown[]).entries()) {
    const checkpoint = asRecord(checkpointValue, `${label} checkpoint ${index}`);
    const expectedKeys = ["id", "label", "status"];
    if (checkpoint.status === "completed") {
      expectedKeys.push("completed_at", "completed_by", "evidence");
      expectActor(checkpoint.completed_by, `${label} checkpoint ${index} completed_by`);
    }
    expect(Object.keys(checkpoint).sort(), `${label} checkpoint ${index}`).toEqual(
      expectedKeys.sort(),
    );
    expect(["pending", "completed"], `${label} checkpoint ${index}`).toContain(checkpoint.status);
  }
}

function expectWorldRevision(value: unknown, label: string): void {
  const world = expectExactKeys(
    value,
    ["revision", "snapshot", "created_at", "created_by", "reason"],
    label,
  );
  expectActor(world.created_by, `${label} created_by`);
  const snapshot = expectExactKeys(
    world.snapshot,
    ["shift", "operational_notes"],
    `${label} snapshot`,
  );
  const shift = expectExactKeys(
    snapshot.shift,
    [
      "id",
      "name",
      "site_name",
      "timezone",
      "start_at",
      "end_at",
      "people",
      "assets",
      "zones",
      "demands",
    ],
    `${label} shift`,
  );
  for (const key of ["people", "assets", "zones", "demands"] as const) {
    expect(shift[key], `${label} shift ${key}`).toEqual(expect.any(Array));
  }
  expect(snapshot.operational_notes, label).toEqual(expect.any(Array));
  for (const [index, personValue] of (shift.people as readonly unknown[]).entries()) {
    const person = expectExactKeys(
      personValue,
      ["id", "name", "skills", "availability"],
      `${label} person ${index}`,
    );
    expect(person.skills, label).toEqual(expect.any(Array));
    expect(person.availability, label).toEqual(expect.any(Array));
    for (const [windowIndex, window] of (person.availability as readonly unknown[]).entries()) {
      expectExactKeys(
        window,
        ["start_at", "end_at"],
        `${label} person ${index} availability ${windowIndex}`,
      );
    }
  }
  for (const [index, assetValue] of (shift.assets as readonly unknown[]).entries()) {
    const asset = expectExactKeys(
      assetValue,
      ["id", "name", "kind", "availability"],
      `${label} asset ${index}`,
    );
    expect(asset.availability, label).toEqual(expect.any(Array));
    for (const [windowIndex, window] of (asset.availability as readonly unknown[]).entries()) {
      expectExactKeys(
        window,
        ["start_at", "end_at"],
        `${label} asset ${index} availability ${windowIndex}`,
      );
    }
  }
  for (const [index, zone] of (shift.zones as readonly unknown[]).entries()) {
    expectExactKeys(
      zone,
      ["id", "name", "capacity", "closed", "reachable"],
      `${label} zone ${index}`,
    );
  }
  for (const [index, demand] of (shift.demands as readonly unknown[]).entries()) {
    expectExactKeys(
      demand,
      ["id", "description", "quantity", "destination_zone_id", "deadline"],
      `${label} demand ${index}`,
    );
  }
}

function expectRehearsalArtifact(value: unknown, label: string): void {
  const artifact = expectExactKeys(
    value,
    [
      "id",
      "run_id",
      "result_digest",
      "world_revision",
      "plan_revision",
      "scenario",
      "seed",
      "actor",
      "occurred_at",
      "rehearsal_policy_id",
      "rehearsal_policy_version",
      "baseline_eligible",
      "metrics",
      "trace",
      "global_blockers",
    ],
    label,
  );
  expect(artifact).not.toHaveProperty("status");
  expect(artifact.result_digest, label).toMatch(/^[a-f0-9]{64}$/);
  expect(artifact.run_id, label).toBe(`rehearsal-${String(artifact.result_digest)}`);
  expectActor(artifact.actor, `${label} actor`);
  expectExactKeys(artifact.scenario, ["id", "name", "disruptions"], `${label} scenario`);

  const metrics = expectExactKeys(
    artifact.metrics,
    [
      "task_count",
      "completed_tasks",
      "blocked_tasks",
      "late_minutes",
      "deadline_breaches",
      "blocking_conflicts",
    ],
    `${label} metrics`,
  );
  const trace = artifact.trace as readonly unknown[];
  expect(trace, label).toEqual(expect.any(Array));
  expect(trace, label).toHaveLength(metrics.task_count as number);
  for (const [index, entryValue] of trace.entries()) {
    const entry = expectExactKeys(
      entryValue,
      ["task_id", "status", "start_minute", "end_minute", "blockers", "note"],
      `${label} trace ${index}`,
    );
    expect(["completed", "blocked"], `${label} trace ${index}`).toContain(entry.status);
  }
  expect(
    trace.filter((entry) => asRecord(entry, label).status === "completed"),
    label,
  ).toHaveLength(metrics.completed_tasks as number);
  expect(
    trace.filter((entry) => asRecord(entry, label).status === "blocked"),
    label,
  ).toHaveLength(metrics.blocked_tasks as number);
  expect(artifact.global_blockers, label).toEqual(expect.any(Array));
  for (const [index, blocker] of (artifact.global_blockers as readonly unknown[]).entries()) {
    expectConflict(blocker, `${label} global blocker ${index}`);
  }
}

function expectRoomContextContract(value: unknown, label: string): void {
  expect(isRoomContext(value), label).toBe(true);
  const context = asRecord(value, label);
  const allowedContextKeys = new Set([
    "ok",
    "room_id",
    "world_revision",
    "plan_revision",
    "plan_world_revision",
    "plan_digest",
    "assessment",
    "rehearsal_policy",
    "world",
    "world_unchanged",
    "plan",
    "protected_task_obligations",
    "assumptions",
    "latest_reversible_change",
    "latest_rehearsal_artifact",
    "approval_request",
    "approval",
    "activity",
  ]);
  expect(
    Object.keys(context).every((key) => allowedContextKeys.has(key)),
    `${label} context keys`,
  ).toBe(true);
  const assessment = asRecord(context.assessment, `${label} assessment`);
  expect(assessment, `${label} assessment`).toMatchObject({
    status: expect.stringMatching(/^(stale|blocked|rehearsal_required|ready|approved)$/),
    world_revision: context.world_revision,
    plan_revision: context.plan_revision,
    plan_world_revision: context.plan_world_revision,
    conflicts: expect.any(Array),
  });
  for (const [index, conflict] of (assessment.conflicts as readonly unknown[]).entries()) {
    expectConflict(conflict, `${label} assessment conflict ${index}`);
  }
  if (assessment.rehearsal !== undefined) {
    expectRehearsalArtifact(assessment.rehearsal, `${label} assessment rehearsal`);
  }
  if (assessment.approval !== undefined) {
    expectApprovalArtifact(assessment.approval, `${label} assessment approval`);
  }
  if (assessment.status === "ready" || assessment.status === "approved") {
    expect(assessment.rehearsal, `${label} accepted rehearsal`).toBeDefined();
    expect(assessment.conflicts, `${label} ready conflicts`).toEqual([]);
  }
  if (assessment.status === "approved") {
    expect(assessment.approval, `${label} exact approval`).toBeDefined();
  }
  if (assessment.status === "stale") {
    expect(context.plan_world_revision, `${label} stale plan basis`).not.toBe(
      context.world_revision,
    );
  } else {
    expect(context.plan_world_revision, `${label} current plan basis`).toBe(context.world_revision);
  }

  const policy = expectExactKeys(
    context.rehearsal_policy,
    ["id", "version", "scenario", "seed"],
    `${label} rehearsal policy`,
  );
  expectExactKeys(
    policy.scenario,
    ["id", "name", "disruptions"],
    `${label} rehearsal policy scenario`,
  );

  if (context.world !== undefined) expectWorldRevision(context.world, `${label} world`);
  if (context.world_unchanged !== undefined) {
    expect(context.world_unchanged, label).toBe(true);
  }
  if (context.plan !== undefined) {
    expectPlanRevision(context.plan, `${label} plan`);
    expectProtectedTaskObligations(
      context.protected_task_obligations,
      `${label} protected task obligations`,
    );
  } else {
    expect(context, label).not.toHaveProperty("protected_task_obligations");
  }
  if (context.assumptions !== undefined) {
    expect(context.assumptions, label).toEqual(expect.any(Array));
    for (const [index, assumption] of (context.assumptions as readonly unknown[]).entries()) {
      expectAssumption(assumption, `${label} assumption ${index}`);
    }
  }
  if (context.latest_rehearsal_artifact !== undefined) {
    expectRehearsalArtifact(
      context.latest_rehearsal_artifact,
      `${label} latest rehearsal artifact`,
    );
  }
  if (context.approval_request !== undefined) {
    expectApprovalRequest(context.approval_request, `${label} approval request`);
  }
  if (context.approval !== undefined) {
    expectApprovalArtifact(context.approval, `${label} approval`);
  }
  if (context.latest_reversible_change !== undefined) {
    expectExactKeys(
      context.latest_reversible_change,
      ["activity_id", "label", "from_revision", "to_revision", "agent_undo_allowed"],
      `${label} latest reversible change`,
    );
  }
  if (context.activity !== undefined) {
    expect(context.activity, label).toEqual(expect.any(Array));
    for (const [index, activityValue] of (context.activity as readonly unknown[]).entries()) {
      const activity = asRecord(activityValue, `${label} activity ${index}`);
      const allowedActivityKeys = new Set([
        "id",
        "sequence",
        "occurred_at",
        "actor",
        "type",
        "summary",
        "world_revision",
        "plan_revision",
        "rehearsal_artifact_id",
        "reversible_change",
        "compensates_activity_id",
        "lifecycle_subject",
      ]);
      expect(
        Object.keys(activity).every((key) => allowedActivityKeys.has(key)),
        `${label} activity ${index} keys`,
      ).toBe(true);
      expect(activity, `${label} activity ${index}`).toMatchObject({
        id: expect.any(String),
        sequence: expect.any(Number),
        occurred_at: expect.any(String),
        type: expect.any(String),
        summary: expect.any(String),
        world_revision: expect.any(Number),
      });
      expectActor(activity.actor, `${label} activity ${index} actor`);
      if (activity.reversible_change !== undefined) {
        expectExactKeys(
          activity.reversible_change,
          ["kind", "from_revision", "to_revision", "label"],
          `${label} activity ${index} reversible change`,
        );
      }
      const lifecycleSubjectKinds = {
        assumption_evidence_attached: "assumption_evidence",
        assumption_verified: "assumption_verification",
        checkpoint_completed: "checkpoint_completion",
      } as const;
      const expectedSubjectKind =
        lifecycleSubjectKinds[activity.type as keyof typeof lifecycleSubjectKinds];
      if (expectedSubjectKind === undefined) {
        expect(activity, `${label} activity ${index} lifecycle subject`).not.toHaveProperty(
          "lifecycle_subject",
        );
      } else {
        const expectedKeys =
          expectedSubjectKind === "assumption_evidence"
            ? ["kind", "assumption_id", "evidence_id"]
            : expectedSubjectKind === "assumption_verification"
              ? ["kind", "assumption_id"]
              : ["kind", "checkpoint_id"];
        const subject = expectExactKeys(
          activity.lifecycle_subject,
          expectedKeys,
          `${label} activity ${index} lifecycle subject`,
        );
        expect(subject.kind, `${label} activity ${index} lifecycle subject kind`).toBe(
          expectedSubjectKind,
        );
      }
    }
  }
}

describe("WebMCP evaluation dataset", () => {
  it("covers every registered tool without inventing an approval tool", () => {
    const selectedTools = new Set(
      evalCases.flatMap((testCase) =>
        testCase.expectedCall.map((expected) => expected.functionName),
      ),
    );

    expect(selectedTools).toEqual(new Set(SHIFT_TOOL_NAMES));
    expect(selectedTools.has("approve_shift_plan")).toBe(false);
    expect(Object.keys(SHIFT_TOOL_METADATA)).toEqual(SHIFT_TOOL_NAMES);
  });

  it("uses unique named prompts, explicit tool results, and context-first call chains", () => {
    expect(new Set(evalCases.map((testCase) => testCase.name)).size).toBe(evalCases.length);

    for (const testCase of evalCases) {
      expect(testCase.messages).toHaveLength(1);
      expect(testCase.messages[0]?.content.trim().length).toBeGreaterThan(20);
      expect(testCase.expectedCall.length).toBeGreaterThan(0);

      for (const expected of testCase.expectedCall) {
        expect(expected.mockOutput, `${testCase.name}: ${expected.functionName}`).toBeDefined();
        expect(expected.result, `${testCase.name}: ${expected.functionName}`).toBeDefined();
      }

      if (testCase.expectedCall.length > 1) {
        expect(testCase.expectedCall[0]?.functionName, testCase.name).toBe("read_shift_context");
      }
    }
  });

  it("passes every read context mock through the production RoomContext contract", () => {
    const contextCalls = callsFor("read_shift_context");
    expect(contextCalls).toHaveLength(12);

    for (const [index, expected] of contextCalls.entries()) {
      const label = `read_shift_context mock ${index + 1}`;
      expectRoomContextContract(expected.mockOutput, label);

      const include = asRecord(expected.arguments, `${label} arguments`).include;
      expect(include, `${label} include`).toEqual(expect.any(Array));
      const sections = new Set(include as readonly string[]);
      if (sections.has("world")) {
        const hasWorld = Object.hasOwn(expected.mockOutput, "world");
        const hasWorldUnchanged = Object.hasOwn(expected.mockOutput, "world_unchanged");
        expect(Number(hasWorld) + Number(hasWorldUnchanged), `${label} world projection XOR`).toBe(
          1,
        );
        const knownWorldRevision = asRecord(
          expected.arguments,
          `${label} arguments`,
        ).known_world_revision;
        expect(hasWorldUnchanged, `${label} known world projection`).toBe(
          knownWorldRevision === expected.mockOutput.world_revision,
        );
      } else {
        expect(expected.mockOutput, `${label} world projection`).not.toHaveProperty("world");
        expect(expected.mockOutput, `${label} world projection`).not.toHaveProperty(
          "world_unchanged",
        );
      }
      if (sections.has("plan")) {
        expectPlanRevision(expected.mockOutput.plan, `${label} plan projection`);
        expect(expected.mockOutput, `${label} protected plan projection`).toHaveProperty(
          "protected_task_obligations",
        );
      } else {
        expect(expected.mockOutput, `${label} plan projection`).not.toHaveProperty("plan");
        expect(expected.mockOutput, `${label} protected plan projection`).not.toHaveProperty(
          "protected_task_obligations",
        );
      }
      if (sections.has("assumptions")) {
        expect(expected.mockOutput.assumptions, `${label} assumptions projection`).toEqual(
          expect.any(Array),
        );
      } else {
        expect(expected.mockOutput, `${label} assumptions projection`).not.toHaveProperty(
          "assumptions",
        );
      }
      if (sections.has("activity")) {
        expect(expected.mockOutput.activity, `${label} activity projection`).toEqual(
          expect.any(Array),
        );
      } else {
        expect(expected.mockOutput, `${label} activity projection`).not.toHaveProperty("activity");
      }
      if (!sections.has("gates")) {
        for (const key of [
          "latest_reversible_change",
          "latest_rehearsal_artifact",
          "approval_request",
          "approval",
        ]) {
          expect(expected.mockOutput, `${label} gates projection`).not.toHaveProperty(key);
        }
      }
    }
  });

  it("passes every successful mutation mock through the production API envelope", () => {
    const successfulMutations = expectedCalls.filter(
      (expected) => mutationToolNames.has(expected.functionName) && expected.mockOutput.ok === true,
    );
    expect(successfulMutations).toHaveLength(8);

    for (const expected of successfulMutations) {
      const label = `${expected.functionName} success`;
      expect(isShiftApiResponse(expected.mockOutput), label).toBe(true);
      expect(expected.mockOutput.operation_id, label).toEqual(expect.any(String));
      expectRoomContextContract(expected.mockOutput.context, `${label} context`);
      const context = asRecord(expected.mockOutput.context, `${label} context`);
      for (const required of [
        "world",
        "plan",
        "protected_task_obligations",
        "assumptions",
        "activity",
        "latest_reversible_change",
      ]) {
        expect(context, `${label} complete context`).toHaveProperty(required);
      }
      expect(context, `${label} complete world`).not.toHaveProperty("world_unchanged");
      const expectedGateKeys = [
        "latest_reversible_change",
        ...(["run_shift_simulation", "request_shift_approval"].includes(expected.functionName)
          ? ["latest_rehearsal_artifact"]
          : []),
        ...(expected.functionName === "request_shift_approval" ? ["approval_request"] : []),
      ];
      const actualGateKeys = Object.keys(context)
        .filter((key) =>
          [
            "latest_reversible_change",
            "latest_rehearsal_artifact",
            "approval_request",
            "approval",
          ].includes(key),
        )
        .sort();
      expect(actualGateKeys, `${label} exact gate projection`).toEqual(expectedGateKeys.sort());
    }
  });

  it("uses complete mutation results for each domain response contract", () => {
    const planMutations = expectedCalls.filter(
      (expected) =>
        ["propose_shift_plan", "revise_shift_plan", "attach_shift_evidence"].includes(
          expected.functionName,
        ) && expected.mockOutput.ok === true,
    );
    expect(planMutations).toHaveLength(4);
    for (const expected of planMutations) {
      expectPlanRevision(expected.mockOutput.result, `${expected.functionName} result`);
      const result = asRecord(expected.mockOutput.result, `${expected.functionName} result`);
      const context = asRecord(expected.mockOutput.context, `${expected.functionName} context`);
      expect(result.revision, `${expected.functionName} revision`).toBe(context.plan_revision);
      expect(result.world_revision, `${expected.functionName} world revision`).toBe(
        context.world_revision,
      );
      expect(result, `${expected.functionName} current plan`).toEqual(context.plan);
    }

    const simulations = callsFor("run_shift_simulation");
    expect(simulations).toHaveLength(2);
    for (const [index, expected] of simulations.entries()) {
      expectRehearsalArtifact(expected.mockOutput.result, `simulation result ${index + 1}`);
      const result = asRecord(expected.mockOutput.result, `simulation result ${index + 1}`);
      const context = asRecord(expected.mockOutput.context, `simulation context ${index + 1}`);
      expect(result.world_revision, `simulation result ${index + 1}`).toBe(context.world_revision);
      expect(result.plan_revision, `simulation result ${index + 1}`).toBe(context.plan_revision);
      expect(result, `simulation result ${index + 1} current artifact`).toEqual(
        context.latest_rehearsal_artifact,
      );
      const traceTaskIds = (result.trace as readonly unknown[])
        .map((entry) => String(asRecord(entry, "simulation trace").task_id))
        .sort();
      const plan = asRecord(context.plan, `simulation context plan ${index + 1}`);
      const snapshot = asRecord(plan.snapshot, `simulation context snapshot ${index + 1}`);
      const planTaskIds = (snapshot.tasks as readonly unknown[])
        .map((task) => String(asRecord(task, "simulation plan task").id))
        .sort();
      expect(traceTaskIds, `simulation result ${index + 1} task coverage`).toEqual(planTaskIds);
    }

    const approvalRequest = callsFor("request_shift_approval").find(
      (expected) => expected.mockOutput.ok === true,
    );
    expect(approvalRequest).toBeDefined();
    expectApprovalRequest(approvalRequest?.mockOutput.result, "approval request result");
    const approvalResult = asRecord(approvalRequest?.mockOutput.result, "approval request result");
    const approvalContext = asRecord(
      approvalRequest?.mockOutput.context,
      "approval request context",
    );
    expect(approvalResult.world_revision).toBe(approvalContext.world_revision);
    expect(approvalResult.plan_revision).toBe(approvalContext.plan_revision);
    expect(approvalResult.plan_digest).toBe(approvalContext.plan_digest);
    expect(approvalResult).toEqual(approvalContext.approval_request);

    const undo = callsFor("undo_last_plan_change")[0];
    expect(undo).toBeDefined();
    expectExactKeys(
      undo?.mockOutput.result,
      ["activity_id", "label", "kind", "restored_as_revision"],
      "undo result",
    );
    expect(asRecord(undo?.mockOutput.result, "undo result").restored_as_revision).toBe(
      asRecord(undo?.mockOutput.context, "undo context").plan_revision,
    );
  });

  it("uses production read-only and failure envelopes", () => {
    const conflictCall = callsFor("inspect_conflicts")[0];
    expect(conflictCall).toBeDefined();
    const conflictOutput = expectExactKeys(
      conflictCall?.mockOutput,
      ["ok", "world_revision", "plan_revision", "status", "conflicts"],
      "conflict inspection",
    );
    expect(conflictOutput.conflicts).toEqual(expect.any(Array));
    for (const [index, conflict] of (conflictOutput.conflicts as readonly unknown[]).entries()) {
      expectConflict(conflict, `conflict inspection conflict ${index}`);
    }

    const staleFailure = callsFor("request_shift_approval").find(
      (expected) => expected.mockOutput.ok === false,
    );
    expect(staleFailure).toBeDefined();
    expect(isShiftApiFailure(staleFailure?.mockOutput), "stale approval failure").toBe(true);
    expectExactKeys(
      staleFailure?.mockOutput.context,
      ["world_revision", "plan_revision", "plan_world_revision", "assessment_status"],
      "stale approval context",
    );
  });

  it("uses Worker-projected plan keys in context mocks", () => {
    const contextCalls = callsFor("read_shift_context");
    for (const expected of contextCalls) {
      expect(expected.mockOutput).not.toHaveProperty("plan_template");
    }

    const contextCallsWithPlans = contextCalls.filter((expected) => "plan" in expected.mockOutput);

    expect(contextCallsWithPlans.length).toBeGreaterThan(0);
    for (const expected of contextCallsWithPlans) {
      const plan = asRecord(expected.mockOutput.plan, "context plan");
      const snapshot = asRecord(plan.snapshot, "context plan snapshot");
      expect(snapshot).not.toHaveProperty("plan_id");
      if ("title" in snapshot) {
        expect(snapshot).toHaveProperty("id");
      }

      if (Array.isArray(snapshot.tasks)) {
        for (const task of snapshot.tasks) {
          expect(task).toHaveProperty("id");
          expect(task).not.toHaveProperty("task_id");
        }
      }
      if (Array.isArray(snapshot.assumptions)) {
        for (const assumption of snapshot.assumptions) {
          expect(assumption).toHaveProperty("id");
          expect(assumption).not.toHaveProperty("assumption_id");
        }
      }
      if (Array.isArray(snapshot.checkpoints)) {
        for (const checkpoint of snapshot.checkpoints) {
          expect(checkpoint).toHaveProperty("id");
          expect(checkpoint).not.toHaveProperty("checkpoint_id");
        }
      }
    }
  });

  it("models rehearsal artifacts with metrics instead of a fictional status", () => {
    const rehearsalArtifacts = callsFor("run_shift_simulation").map((expected) =>
      asRecord(expected.mockOutput.result, "simulation result"),
    );
    const approvalContext = callsFor("read_shift_context").find(
      (expected) => "latest_rehearsal_artifact" in expected.mockOutput,
    );
    expect(approvalContext).toBeDefined();
    rehearsalArtifacts.push(
      asRecord(approvalContext?.mockOutput.latest_rehearsal_artifact, "latest rehearsal artifact"),
    );

    for (const artifact of rehearsalArtifacts) {
      expect(artifact).not.toHaveProperty("status");
      expect(artifact.baseline_eligible).toEqual(expect.any(Boolean));
      const metrics = asRecord(artifact.metrics, "rehearsal metrics");
      expect(Object.keys(metrics).sort()).toEqual(
        [
          "blocked_tasks",
          "blocking_conflicts",
          "completed_tasks",
          "deadline_breaches",
          "late_minutes",
          "task_count",
        ].sort(),
      );
      expect(metrics).toMatchObject({
        task_count: expect.any(Number),
        completed_tasks: expect.any(Number),
        blocked_tasks: expect.any(Number),
        late_minutes: expect.any(Number),
        deadline_breaches: expect.any(Number),
        blocking_conflicts: expect.any(Number),
      });
      expect(artifact.global_blockers).toEqual(expect.any(Array));
    }
  });

  it("uses the approval-request id returned by the Worker", () => {
    const successfulRequest = callsFor("request_shift_approval").find(
      (expected) => expected.mockOutput.ok === true,
    );
    expect(successfulRequest).toBeDefined();
    const result = asRecord(successfulRequest?.mockOutput.result, "approval request result");

    const context = asRecord(successfulRequest?.mockOutput.context, "approval request context");
    const projectedRequest = asRecord(context.approval_request, "projected approval request");
    expect(result.id).toEqual(expect.stringMatching(/^approval-request-[1-9][0-9]*$/));
    expect(result.id).toBe(projectedRequest.id);
    expect(result).not.toHaveProperty("request_id");
  });

  it("models the structured Briefing contract and exact approved fingerprint", () => {
    const briefingCall = callsFor("read_approved_briefing")[0];
    expect(briefingCall).toBeDefined();
    expectExactKeys(briefingCall?.mockOutput, ["ok", "result"], "briefing response");
    const result = asRecord(briefingCall?.mockOutput.result, "briefing result");

    expect(result).not.toHaveProperty("approval_artifact_id");
    expect(result).not.toHaveProperty("planning_aid_only");
    expect(Object.keys(result).sort()).toEqual(
      [
        "approval",
        "assignments",
        "fingerprint",
        "objective",
        "rendered_text",
        "shift_window",
        "title",
        "verified_assumptions",
      ].sort(),
    );
    expect(result).toMatchObject({
      title: expect.any(String),
      shift_window: expect.any(String),
      objective: expect.any(String),
      assignments: expect.any(Array),
      verified_assumptions: expect.any(Array),
      approval: expect.any(String),
      rendered_text: expect.any(String),
    });
    expect(result.assignments).toHaveLength(8);
    const assignmentTaskIds = new Set<string>();
    for (const [index, assignment] of (result.assignments as readonly unknown[]).entries()) {
      const structuredAssignment = expectExactKeys(
        assignment,
        ["task_id", "text"],
        `briefing assignment ${index}`,
      );
      expect(structuredAssignment.task_id).toEqual(expect.any(String));
      assignmentTaskIds.add(String(structuredAssignment.task_id));
      expect(structuredAssignment.text).toEqual(expect.any(String));
      expect(result.rendered_text).toContain(structuredAssignment.text);
    }
    expect(assignmentTaskIds.size).toBe(8);
    const briefingArguments = asRecord(briefingCall?.arguments, "briefing arguments");
    const briefingContextCall = evalCases
      .find((testCase) => testCase.name.includes("approved fingerprint"))
      ?.expectedCall.find((expected) => expected.functionName === "read_shift_context");
    const approvedContext = asRecord(briefingContextCall?.mockOutput, "approved briefing context");
    expect(result.fingerprint).toEqual({
      world_revision: briefingArguments.expected_world_revision,
      plan_revision: briefingArguments.expected_plan_revision,
      plan_digest: approvedContext.plan_digest,
    });
    expect(approvedContext.assessment).toMatchObject({ status: "approved" });
    expect(approvedContext.approval).toBeDefined();
    expect(result.rendered_text).toContain(result.title);
    expect(result.rendered_text).toContain(result.objective);
    expect(result.rendered_text).toContain(result.approval);
    expect(result.rendered_text).toContain(
      asRecord(result.fingerprint, "briefing fingerprint").plan_digest,
    );
  });

  it("limits undo to the latest agent-authored draft change", () => {
    const undoCase = evalCases.find((testCase) => testCase.name.includes("agent-authored draft"));
    expect(undoCase).toBeDefined();
    expect(undoCase?.messages[0]?.content).toContain("agent_undo_allowed is true");

    const context = undoCase?.expectedCall.find(
      (expected) => expected.functionName === "read_shift_context",
    );
    const reversible = asRecord(
      context?.mockOutput.latest_reversible_change,
      "latest reversible change",
    );
    expect(reversible).toMatchObject({
      activity_id: expect.stringMatching(/^activity-[1-9][0-9]*$/),
      from_revision: expect.any(Number),
      to_revision: expect.any(Number),
      agent_undo_allowed: true,
    });

    const undo = undoCase?.expectedCall.find(
      (expected) => expected.functionName === "undo_last_plan_change",
    );
    const undoArguments = asRecord(undo?.arguments, "undo arguments");
    const undoResult = asRecord(undo?.mockOutput.result, "undo result");
    const undoContext = asRecord(undo?.mockOutput.context, "undo context");
    expect(undoArguments.target_change_id).toBe(reversible.activity_id);
    expect(undoResult).toEqual({
      activity_id: reversible.activity_id,
      label: reversible.label,
      kind: "plan",
      restored_as_revision: undoContext.plan_revision,
    });
  });

  it("models an exact stale rejection followed by both Dock 3 repairs", () => {
    const staleCase = evalCases.find((testCase) => testCase.name.includes("plan-stale"));
    expect(staleCase).toBeDefined();
    expect(staleCase?.expectedCall.map((call) => call.functionName)).toEqual([
      "read_shift_context",
      "request_shift_approval",
      "read_shift_context",
      "request_shift_approval",
      "revise_shift_plan",
    ]);

    const racedRequest = staleCase?.expectedCall[1]?.mockOutput as {
      readonly error?: { readonly code?: string };
    };
    expect(racedRequest.error?.code).toBe("revision_conflict");
    const rejectedRequest = staleCase?.expectedCall[3]?.mockOutput as {
      readonly error?: { readonly code?: string };
      readonly context?: { readonly assessment_status?: string };
    };
    expect(rejectedRequest.error?.code).toBe("plan_stale");
    expect(rejectedRequest.context?.assessment_status).toBe("stale");

    const repair = staleCase?.expectedCall[4]?.arguments as {
      readonly expected_world_revision?: number;
      readonly expected_plan_revision?: number;
      readonly changes?: readonly {
        readonly task?: { readonly task_id?: string; readonly zone_id?: string };
      }[];
    };
    expect(repair.expected_world_revision).toBe(2);
    expect(repair.expected_plan_revision).toBe(3);
    expect(repair.changes).toHaveLength(2);
    expect(repair.changes?.map((change) => change.task?.task_id)).toEqual([
      "stage-dock-3",
      "dispatch-dock-3",
    ]);
    expect(repair.changes?.every((change) => change.task?.zone_id === "dock-5")).toBe(true);
  });
});
