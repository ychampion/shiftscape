/// <reference types="webmcp-types" />

import { describe, expect, it, vi } from "vitest";

import type { RequestShiftApprovalInput, ShiftApi, ShiftToolResult } from "./contracts";
import { registerShiftTools, SHIFT_TOOL_METADATA, SHIFT_TOOL_NAMES } from "./register-shift-tools";
import { SHIFT_TOOL_INPUT_SCHEMAS } from "./schemas";
import { ProposePlanBodySchema, RevisePlanBodySchema } from "../../worker/room-schemas";

interface CapturedRegistration {
  readonly tool: WebMCP.ModelContextTool;
  readonly options: WebMCP.ModelContextRegisterToolOptions | undefined;
}

const compactResult: ShiftToolResult = {
  ok: true,
  world_revision: 7,
  summary: "ready",
};

function createApi(): ShiftApi {
  return {
    readShiftContext: vi.fn(async () => compactResult),
    proposeShiftPlan: vi.fn(async () => compactResult),
    reviseShiftPlan: vi.fn(async () => compactResult),
    inspectConflicts: vi.fn(async () => compactResult),
    runShiftSimulation: vi.fn(async () => compactResult),
    attachShiftEvidence: vi.fn(async () => compactResult),
    undoLastPlanChange: vi.fn(async () => compactResult),
    requestShiftApproval: vi.fn(async () => compactResult),
    readApprovedBriefing: vi.fn(async () => compactResult),
  };
}

function createModelContext(register?: (registration: CapturedRegistration) => Promise<void>) {
  const registrations: CapturedRegistration[] = [];
  const registerTool = vi.fn(
    async (tool: WebMCP.ModelContextTool, options?: WebMCP.ModelContextRegisterToolOptions) => {
      const registration = { tool, options };
      registrations.push(registration);
      await register?.(registration);
    },
  );

  return {
    registrations,
    modelContext: { registerTool } as unknown as WebMCP.ModelContext,
  };
}

function getTool(registrations: readonly CapturedRegistration[], name: string) {
  const registration = registrations.find((candidate) => candidate.tool.name === name);
  if (!registration) {
    throw new Error(`Expected ${name} to be registered`);
  }
  return registration.tool;
}

function visitSchema(
  schema: unknown,
  visitor: (value: Readonly<Record<string, unknown>>) => void,
): void {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema)) {
    for (const item of schema) visitSchema(item, visitor);
    return;
  }

  const record = schema as Readonly<Record<string, unknown>>;
  visitor(record);
  for (const value of Object.values(record)) visitSchema(value, visitor);
}

describe("registerShiftTools", () => {
  it("registers the complete, intentionally bounded tool surface", async () => {
    const api = createApi();
    const { modelContext, registrations } = createModelContext();

    const registration = registerShiftTools(api, { modelContext });
    await registration.ready;

    expect(registration.supported).toBe(true);
    expect(registrations.map(({ tool }) => tool.name)).toEqual(SHIFT_TOOL_NAMES);
    expect(registrations).toHaveLength(9);
    expect(registrations.map(({ tool }) => tool.name)).not.toContain("approve_shift_plan");
    expect(registrations.map(({ tool }) => tool.name)).not.toContain("grant_shift_approval");
  });

  it("advertises the complete server-owned planning contract on both plan mutation tools", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(createApi(), { modelContext });
    await registration.ready;

    expect(getTool(registrations, "propose_shift_plan").description).toContain(
      "Server-owned safety and demand operations",
    );
    expect(getTool(registrations, "propose_shift_plan").description).toContain(
      "dependency closure",
    );
    expect(getTool(registrations, "propose_shift_plan").description).toContain(
      "minimum work and quantity",
    );
    expect(getTool(registrations, "propose_shift_plan").description).toContain("approved zones");
    expect(getTool(registrations, "propose_shift_plan").description).toContain(
      "linked same-zone handoffs",
    );
    expect(getTool(registrations, "revise_shift_plan").description).toContain(
      "safety, demand, prerequisite, capability, quantity, approved-zone, linked-handoff",
    );
  });

  it("publishes strict Draft 2020-12 schemas with bounded strings and arrays", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(createApi(), { modelContext });
    await registration.ready;

    for (const { tool } of registrations) {
      const schema = tool.inputSchema as Readonly<Record<string, unknown>>;
      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);

      visitSchema(schema, (node) => {
        if (node.properties && typeof node.properties === "object") {
          for (const propertyName of Object.keys(node.properties)) {
            expect(propertyName, `${tool.name} exposes a non-snake-case field`).toMatch(
              /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/,
            );
          }
        }

        if (node.type === "object") {
          expect(node.additionalProperties, `${tool.name} contains an open object`).toBe(false);
        }

        if (node.type === "array") {
          expect(node.maxItems, `${tool.name} contains an unbounded array`).toEqual(
            expect.any(Number),
          );
        }

        if (node.type === "string" && !node.const && !node.enum) {
          const boundedByLength = typeof node.maxLength === "number";
          const boundedByPattern = typeof node.pattern === "string" && node.pattern.includes("{");
          expect(
            boundedByLength || boundedByPattern,
            `${tool.name} contains an unbounded string`,
          ).toBe(true);
        }
      });
    }
  });

  it("requires idempotency and exact revision preconditions for every mutation", () => {
    const mutationNames = [
      "propose_shift_plan",
      "revise_shift_plan",
      "run_shift_simulation",
      "attach_shift_evidence",
      "undo_last_plan_change",
      "request_shift_approval",
    ] as const;

    for (const name of mutationNames) {
      const required = SHIFT_TOOL_INPUT_SCHEMAS[name].required;
      expect(required).toEqual(
        expect.arrayContaining([
          "operation_id",
          "expected_world_revision",
          "expected_plan_revision",
        ]),
      );
    }
  });

  it("advertises the agent undo boundary in static tool metadata", () => {
    expect(SHIFT_TOOL_METADATA.undo_last_plan_change.description).toContain(
      "agent_undo_allowed is true",
    );
    expect(SHIFT_TOOL_METADATA.undo_last_plan_change.description).toContain(
      "Evidence, verification, checkpoints, human changes, and history cannot be erased",
    );
  });

  it("keeps WebMCP plan reasons aligned with the Worker 240-character boundary", () => {
    expect(SHIFT_TOOL_INPUT_SCHEMAS.propose_shift_plan.properties.reason.maxLength).toBe(240);
    expect(SHIFT_TOOL_INPUT_SCHEMAS.revise_shift_plan.properties.reason.maxLength).toBe(240);

    const overlongReason = "r".repeat(241);
    expect(
      ProposePlanBodySchema.safeParse({
        operation_id: "reason-proposal-0001",
        expected_world_revision: 1,
        expected_plan_revision: 1,
        reason: overlongReason,
        plan: {
          plan_id: "plan-1",
          title: "Plan",
          objective: "Objective",
          tasks: [
            {
              task_id: "task-1",
              title: "Task",
              start_at: "2026-09-15T22:00:00-04:00",
              end_at: "2026-09-15T23:00:00-04:00",
              assignee_ids: [],
              asset_ids: [],
              required_skills: [],
              required_checkpoint_ids: [],
              depends_on_task_ids: [],
            },
          ],
          assumptions: [],
          checkpoints: [],
        },
      }).success,
    ).toBe(false);
    expect(
      RevisePlanBodySchema.safeParse({
        operation_id: "reason-revision-0001",
        expected_world_revision: 1,
        expected_plan_revision: 1,
        reason: overlongReason,
        changes: [{ kind: "remove_task", task_id: "task-1" }],
      }).success,
    ).toBe(false);
  });

  it("requires demand identity and bounded quantity to appear together", () => {
    const taskSchema =
      SHIFT_TOOL_INPUT_SCHEMAS.propose_shift_plan.properties.plan.properties.tasks.items;

    expect(taskSchema.properties.quantity).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 1_000_000,
    });
    expect(taskSchema.allOf).toContainEqual({
      if: { required: ["demand_id"] },
      then: { required: ["quantity"] },
    });
    expect(taskSchema.allOf).toContainEqual({
      if: { required: ["quantity"] },
      then: { required: ["demand_id"] },
    });
  });

  it("accepts only HTTPS evidence references and never treats them as fetch targets", () => {
    const sourceUriSchema = SHIFT_TOOL_INPUT_SCHEMAS.attach_shift_evidence.properties.source_uri;
    const httpsOnly = new RegExp(sourceUriSchema.pattern);

    expect(sourceUriSchema).toMatchObject({
      format: "uri",
      maxLength: 500,
    });
    expect(sourceUriSchema.description).toContain("never fetches");
    expect(httpsOnly.test("https://evidence.example/rehearsals/dock-3")).toBe(true);
    expect(httpsOnly.test("HTTPS://evidence.example/rehearsals/dock-3")).toBe(true);

    for (const unsafeReference of [
      "http://evidence.example/rehearsals/dock-3",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "//evidence.example/rehearsals/dock-3",
    ]) {
      expect(httpsOnly.test(unsafeReference), unsafeReference).toBe(false);
    }
  });

  it("keeps what-if rehearsals distinct from the server-defined approval baseline", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(createApi(), { modelContext });
    await registration.ready;
    const simulationTool = getTool(registrations, "run_shift_simulation");
    const scenarioDescription =
      SHIFT_TOOL_INPUT_SCHEMAS.run_shift_simulation.properties.scenario.description;

    expect(simulationTool.description).toContain("what-if");
    expect(simulationTool.description).toContain("read_shift_context");
    expect(scenarioDescription).toContain("server-defined baseline policy");
    expect(JSON.stringify(SHIFT_TOOL_INPUT_SCHEMAS.run_shift_simulation)).not.toContain(
      "Cedar Point",
    );
  });

  it("allows approval requests to omit their bounded review note", () => {
    const inputWithoutNote: RequestShiftApprovalInput = {
      operation_id: "approval-001",
      expected_world_revision: 7,
      expected_plan_revision: 3,
      plan_digest: "a".repeat(64),
    };
    const schema = SHIFT_TOOL_INPUT_SCHEMAS.request_shift_approval;

    expect(inputWithoutNote).not.toHaveProperty("note");
    expect(schema.required).not.toContain("note");
    expect(schema.properties.note).toMatchObject({ type: "string", maxLength: 500 });
  });

  it("uses accurate read-only and untrusted-content annotations", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(createApi(), { modelContext });
    await registration.ready;

    const readOnlyNames = new Set([
      "read_shift_context",
      "inspect_conflicts",
      "read_approved_briefing",
    ]);

    for (const { tool } of registrations) {
      expect(tool.annotations).toEqual({
        readOnlyHint: readOnlyNames.has(tool.name),
        untrustedContentHint: true,
      });
    }
  });

  it("forwards every snake-case input and execution signal to the injected API", async () => {
    const api = createApi();
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(api, { modelContext });
    await registration.ready;

    const routes = [
      ["read_shift_context", "readShiftContext"],
      ["propose_shift_plan", "proposeShiftPlan"],
      ["revise_shift_plan", "reviseShiftPlan"],
      ["inspect_conflicts", "inspectConflicts"],
      ["run_shift_simulation", "runShiftSimulation"],
      ["attach_shift_evidence", "attachShiftEvidence"],
      ["undo_last_plan_change", "undoLastPlanChange"],
      ["request_shift_approval", "requestShiftApproval"],
      ["read_approved_briefing", "readApprovedBriefing"],
    ] as const;

    for (const [toolName, methodName] of routes) {
      const input = { tool_marker: toolName };
      const signal = new AbortController().signal;

      await expect(getTool(registrations, toolName).execute(input, { signal })).resolves.toBe(
        compactResult,
      );
      expect(api[methodName]).toHaveBeenCalledWith(input, {
        signal: expect.any(AbortSignal),
      });
    }
  });

  it("propagates execution cancellation to long-running API work", async () => {
    const api = createApi();
    api.runShiftSimulation = vi.fn<ShiftApi["runShiftSimulation"]>(
      (_input, { signal }) =>
        new Promise<ShiftToolResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(api, { modelContext });
    await registration.ready;
    const execution = new AbortController();

    const simulationInput = {
      operation_id: "simulation-001",
      expected_world_revision: 7,
      expected_plan_revision: 3,
      scenario: {
        scenario_id: "delay-rehearsal",
        name: "Carrier delay",
        disruptions: [],
      },
      seed: 42,
    };
    const pending = getTool(registrations, "run_shift_simulation").execute(simulationInput, {
      signal: execution.signal,
    });
    execution.abort("agent-cancelled");

    await expect(pending).rejects.toBe("agent-cancelled");
    const forwardedSignal = vi.mocked(api.runShiftSimulation).mock.calls.at(-1)?.[1].signal;
    if (!forwardedSignal) throw new Error("Expected a forwarded execution signal");
    expect(forwardedSignal).not.toBe(execution.signal);
    expect(forwardedSignal.aborted).toBe(true);
    expect(forwardedSignal.reason).toBe("agent-cancelled");
  });

  it("cancels an in-flight mutation when its route registration is disposed", async () => {
    const api = createApi();
    api.reviseShiftPlan = vi.fn<ShiftApi["reviseShiftPlan"]>(
      (_input, { signal }) =>
        new Promise<ShiftToolResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(api, { modelContext });
    await registration.ready;
    const execution = new AbortController();
    const pending = getTool(registrations, "revise_shift_plan").execute(
      {
        operation_id: "revision-001",
        expected_world_revision: 7,
        expected_plan_revision: 3,
        reason: "Move dock handoff",
        changes: [{ kind: "remove_task", task_id: "dock-handoff" }],
      },
      { signal: execution.signal },
    );

    registration.dispose();

    await expect(pending).rejects.toBeDefined();
    const forwardedSignal = vi.mocked(api.reviseShiftPlan).mock.calls.at(-1)?.[1].signal;
    if (!forwardedSignal) throw new Error("Expected a forwarded mutation signal");
    expect(execution.signal.aborted).toBe(false);
    expect(forwardedSignal.aborted).toBe(true);
  });

  it("is a harmless no-op when the browser does not expose document.modelContext", async () => {
    const api = createApi();

    const registration = registerShiftTools(api, {});
    await registration.ready;
    registration.dispose();

    expect(registration.supported).toBe(false);
    for (const method of Object.values(api)) expect(method).not.toHaveBeenCalled();
  });

  it("aborts every registration when the active shift route is disposed", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerShiftTools(createApi(), { modelContext });
    await registration.ready;

    expect(registration.supported).toBe(true);
    if (!registration.supported) throw new Error("Expected WebMCP support");
    expect(registration.signal.aborted).toBe(false);
    expect(registrations.every(({ options }) => options?.signal === registration.signal)).toBe(
      true,
    );

    registration.dispose();
    registration.dispose();

    expect(registration.signal.aborted).toBe(true);
    expect(registrations.every(({ options }) => options?.signal?.aborted)).toBe(true);
  });

  it("cleans up partial registrations when browser registration rejects", async () => {
    const { modelContext, registrations } = createModelContext(async ({ tool }) => {
      if (tool.name === "inspect_conflicts") throw new Error("registration failed");
    });
    const registration = registerShiftTools(createApi(), { modelContext });

    await expect(registration.ready).rejects.toThrow("registration failed");
    expect(registration.supported).toBe(true);
    if (!registration.supported) throw new Error("Expected WebMCP support");
    expect(registration.signal.aborted).toBe(true);
    expect(registrations.every(({ options }) => options?.signal?.aborted)).toBe(true);
  });
});
