/// <reference types="webmcp-types" />

import { describe, expect, it, vi } from "vitest";

import type {
  SiteToolApi,
  SiteToolResult,
  SiteToolUiBridge,
  SiteToolUiEffect,
} from "./site-contracts";
import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "./site-contracts";
import { registerSiteTools, SITE_TOOL_METADATA, SITE_TOOL_NAMES } from "./site-register-tools";
import { SITE_TOOL_INPUT_SCHEMAS } from "./site-schemas";
import {
  getNormalizedSiteTools,
  normalizeRegisteredSiteTool,
  normalizeSiteToolSchema,
} from "./site-tool-inspector";

interface CapturedRegistration {
  readonly tool: WebMCP.ModelContextTool;
  readonly options: WebMCP.ModelContextRegisterToolOptions | undefined;
}

const successResult: SiteToolResult = {
  ok: true,
  status: "ready",
  summary: "Site state is current",
  world_revision: 4,
  plan_revision: 2,
};

function createApi(result: SiteToolResult = successResult): SiteToolApi {
  return {
    readSiteState: vi.fn(async () => result),
    createPourProposal: vi.fn(async () => result),
    revisePourProposal: vi.fn(async () => result),
    runPourRehearsal: vi.fn(async () => result),
    focusRehearsalEvent: vi.fn(async () => result),
    requestPlanReview: vi.fn(async () => result),
    readShiftBriefing: vi.fn(async () => result),
    undoAgentChange: vi.fn(async () => result),
  };
}

function createBridge(present?: (effect: SiteToolUiEffect) => Promise<void>): SiteToolUiBridge {
  return {
    presentToolActivity: vi.fn(async (effect) => {
      await present?.(effect);
    }),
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
  if (!registration) throw new Error(`Expected ${name} to be registered`);
  return registration.tool;
}

function visitSchema(
  schema: unknown,
  visitor: (node: Readonly<Record<string, unknown>>) => void,
): void {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema)) {
    for (const item of schema) visitSchema(item, visitor);
    return;
  }

  const node = schema as Readonly<Record<string, unknown>>;
  visitor(node);
  for (const value of Object.values(node)) visitSchema(value, visitor);
}

describe("site WebMCP surface", () => {
  it("registers exactly the eight spatial collaboration tools", async () => {
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(createApi(), createBridge(), { modelContext });
    await registration.ready;

    expect(registrations.map(({ tool }) => tool.name)).toEqual(SITE_TOOL_NAMES);
    expect(registrations).toHaveLength(8);
    expect(registrations.map(({ tool }) => tool.name)).not.toEqual(
      expect.arrayContaining([
        "approve_plan",
        "set_gate_state",
        "move_barrier",
        "attach_site_evidence",
        "compare_to_baseline",
        "inspect_site_conflicts",
      ]),
    );
  });

  it("stays within Chrome's current tool and parameter character budgets", () => {
    for (const name of SITE_TOOL_NAMES) {
      const metadata = SITE_TOOL_METADATA[name];
      expect(name.length, name).toBeLessThanOrEqual(30);
      expect(metadata.description.length, name).toBeLessThanOrEqual(500);

      visitSchema(metadata.inputSchema, (node) => {
        if (typeof node.description === "string") {
          expect(node.description.length, `${name} parameter description`).toBeLessThanOrEqual(150);
        }
        if (node.properties && typeof node.properties === "object") {
          for (const propertyName of Object.keys(node.properties)) {
            expect(propertyName.length, propertyName).toBeLessThanOrEqual(30);
            expect(propertyName, propertyName).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
          }
        }
      });
    }
  });

  it("publishes strict bounded Draft 2020-12 schemas without agent geometry", () => {
    for (const [name, schema] of Object.entries(SITE_TOOL_INPUT_SCHEMAS)) {
      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);

      visitSchema(schema, (node) => {
        if (node.type === "object") {
          expect(node.additionalProperties, `${name} contains an open object`).toBe(false);
        }
        if (node.type === "array") {
          expect(node.maxItems, `${name} contains an unbounded array`).toEqual(expect.any(Number));
        }
        if (node.type === "string" && !node.const && !node.enum) {
          expect(node.maxLength, `${name} contains an unbounded string`).toEqual(
            expect.any(Number),
          );
        }
      });
    }

    const planningSchemas = JSON.stringify({
      create: SITE_TOOL_INPUT_SCHEMAS.create_pour_proposal,
      revise: SITE_TOOL_INPUT_SCHEMAS.revise_pour_proposal,
    });
    for (const forbiddenField of ["point_mm", "points", "polygon", "coordinates", "gate_state"]) {
      expect(planningSchemas).not.toContain(`"${forbiddenField}"`);
    }
    expect(planningSchemas).toContain('"route_id"');
    expect(planningSchemas).toContain('"scheduled_arrival_second"');
    expect(planningSchemas).not.toContain('"service_dwell_seconds"');
    expect(planningSchemas).not.toContain('"set_service_dwell"');
    expect(SITE_TOOL_INPUT_SCHEMAS.read_site_state.properties.object_ids).toMatchObject({
      type: "array",
      maxItems: 12,
      uniqueItems: true,
    });
  });

  it("requires exact revisions and idempotency for every persistent action", () => {
    const mutationNames = [
      "create_pour_proposal",
      "revise_pour_proposal",
      "run_pour_rehearsal",
      "request_plan_review",
      "undo_agent_change",
    ] as const;

    for (const name of mutationNames) {
      expect(SITE_TOOL_INPUT_SCHEMAS[name].required).toEqual(
        expect.arrayContaining([
          "operation_id",
          "expected_world_revision",
          "expected_plan_revision",
        ]),
      );
    }
  });

  it("marks reads accurately and treats camera focus as a view-state change", () => {
    const readOnlyNames = new Set(["read_site_state", "read_shift_briefing"]);
    for (const name of SITE_TOOL_NAMES) {
      expect(SITE_TOOL_METADATA[name].annotations).toEqual({
        readOnlyHint: readOnlyNames.has(name),
        untrustedContentHint: true,
      });
    }
    expect(SITE_TOOL_METADATA.focus_rehearsal_event.description).toContain("timeline and camera");
    expect(SITE_TOOL_METADATA.request_plan_review.description).toContain("never approves");
  });

  it("routes each tool through the injected API and awaits both visible effects", async () => {
    const api = createApi();
    const bridge = createBridge();
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(api, bridge, { modelContext });
    await registration.ready;

    const routes = [
      ["read_site_state", "readSiteState"],
      ["create_pour_proposal", "createPourProposal"],
      ["revise_pour_proposal", "revisePourProposal"],
      ["run_pour_rehearsal", "runPourRehearsal"],
      ["focus_rehearsal_event", "focusRehearsalEvent"],
      ["request_plan_review", "requestPlanReview"],
      ["read_shift_briefing", "readShiftBriefing"],
      ["undo_agent_change", "undoAgentChange"],
    ] as const;

    for (const [toolName, methodName] of routes) {
      const input = { event_id: `${toolName}-event` };
      const signal = new AbortController().signal;
      await expect(getTool(registrations, toolName).execute(input, { signal })).resolves.toBe(
        successResult,
      );
      expect(api[methodName]).toHaveBeenLastCalledWith(input, {
        signal: expect.any(AbortSignal),
      });
    }

    const effects = vi.mocked(bridge.presentToolActivity).mock.calls.map(([effect]) => effect);
    expect(effects).toHaveLength(SITE_TOOL_NAMES.length * 2);
    for (const name of SITE_TOOL_NAMES) {
      expect(
        effects.filter((effect) => effect.tool_name === name).map((effect) => effect.phase),
      ).toEqual(["started", "settled"]);
    }
  });

  it("supports documented callbacks and Chrome 151 callbacks that omit options", async () => {
    const api = createApi();
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(api, createBridge(), { modelContext });
    await registration.ready;
    if (!registration.supported) throw new Error("Expected WebMCP support");
    const tool = getTool(registrations, "read_site_state");

    const chrome151Execute = tool.execute as unknown as (
      input: Record<string, unknown>,
    ) => Promise<unknown>;
    await expect(chrome151Execute({})).resolves.toBe(successResult);
    expect(vi.mocked(api.readSiteState).mock.calls.at(-1)?.[1].signal).toBe(registration.signal);

    const execution = new AbortController();
    await tool.execute({}, { signal: execution.signal });
    const forwarded = vi.mocked(api.readSiteState).mock.calls.at(-1)?.[1].signal;
    expect(forwarded).not.toBe(execution.signal);
    expect(forwarded).not.toBe(registration.signal);
  });

  it("does not resolve until the settled activity is visibly committed", async () => {
    let releaseSettled: (() => void) | undefined;
    const settledGate = new Promise<void>((resolve) => {
      releaseSettled = resolve;
    });
    const bridge = createBridge(async (effect) => {
      if (effect.phase === "settled") await settledGate;
    });
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(createApi(), bridge, { modelContext });
    await registration.ready;

    let resolved = false;
    const pending = getTool(registrations, "read_site_state").execute(
      {},
      {
        signal: new AbortController().signal,
      },
    ) as Promise<unknown>;
    void pending.then(() => {
      resolved = true;
    });
    await vi.waitFor(() => expect(bridge.presentToolActivity).toHaveBeenCalledTimes(2));
    expect(resolved).toBe(false);

    releaseSettled?.();
    await expect(pending).resolves.toBe(successResult);
  });

  it("presents a rehearsal as the primary surface while retaining its event focus point", async () => {
    const result: SiteToolResult = {
      ok: true,
      status: "rehearsal_ready",
      summary: "Candidate rehearsal recorded seven warning events.",
      rehearsal_id: "rehearsal-2",
      focus: {
        target_id: "event-warning-1",
        point_mm: { x: 42_000, z: 38_000 },
      },
    };
    const bridge = createBridge();
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(createApi(result), bridge, { modelContext });
    await registration.ready;

    await getTool(registrations, "run_pour_rehearsal").execute(
      { target: "candidate" },
      { signal: new AbortController().signal },
    );

    expect(vi.mocked(bridge.presentToolActivity).mock.calls.at(-1)?.[0]).toMatchObject({
      phase: "settled",
      outcome: "success",
      focus: {
        surface: "rehearsal",
        target_id: "rehearsal-2",
        point_mm: { x: 42_000, z: 38_000 },
      },
    });
  });

  it("makes stale, rejected, and thrown errors visible before returning", async () => {
    const stale: SiteToolResult = {
      ok: false,
      status: "stale_world",
      summary: "World revision changed; read the site again",
    };
    const staleBridge = createBridge();
    const staleContext = createModelContext();
    const staleRegistration = registerSiteTools(createApi(stale), staleBridge, {
      modelContext: staleContext.modelContext,
    });
    await staleRegistration.ready;
    await getTool(staleContext.registrations, "revise_pour_proposal").execute(
      {},
      {
        signal: new AbortController().signal,
      },
    );
    expect(vi.mocked(staleBridge.presentToolActivity).mock.calls.at(-1)?.[0]).toMatchObject({
      phase: "settled",
      outcome: "stale",
      summary: "World revision changed; read the site again",
    });

    const rejected: SiteToolResult = {
      ok: false,
      status: "review_blocked",
      summary: "A current candidate rehearsal is required",
    };
    const rejectedBridge = createBridge();
    const rejectedContext = createModelContext();
    const rejectedRegistration = registerSiteTools(createApi(rejected), rejectedBridge, {
      modelContext: rejectedContext.modelContext,
    });
    await rejectedRegistration.ready;
    await getTool(rejectedContext.registrations, "request_plan_review").execute(
      {},
      { signal: new AbortController().signal },
    );
    expect(vi.mocked(rejectedBridge.presentToolActivity).mock.calls.at(-1)?.[0]).toMatchObject({
      phase: "settled",
      outcome: "rejected",
      summary: "A current candidate rehearsal is required",
    });

    const api = createApi();
    api.requestPlanReview = vi.fn(async () => {
      throw new Error("Candidate rehearsal is not current");
    });
    const errorBridge = createBridge();
    const errorContext = createModelContext();
    const errorRegistration = registerSiteTools(api, errorBridge, {
      modelContext: errorContext.modelContext,
    });
    await errorRegistration.ready;
    await expect(
      getTool(errorContext.registrations, "request_plan_review").execute(
        {},
        {
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow("Candidate rehearsal is not current");
    expect(vi.mocked(errorBridge.presentToolActivity).mock.calls.at(-1)?.[0]).toMatchObject({
      phase: "settled",
      outcome: "error",
      summary: "Candidate rehearsal is not current",
    });
  });

  it("cancels registrations and in-flight API work on disposal", async () => {
    const api = createApi();
    api.runPourRehearsal = vi.fn(
      (_input, { signal }) =>
        new Promise<SiteToolResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const { modelContext, registrations } = createModelContext();
    const registration = registerSiteTools(api, createBridge(), { modelContext });
    await registration.ready;
    const pending = getTool(registrations, "run_pour_rehearsal").execute(
      {},
      {
        signal: new AbortController().signal,
      },
    );

    registration.dispose();

    await expect(pending).rejects.toBeDefined();
    expect(registrations.every(({ options }) => options?.signal?.aborted)).toBe(true);
  });

  it("is a harmless no-op without document.modelContext", async () => {
    const api = createApi();
    const bridge = createBridge();
    const registration = registerSiteTools(api, bridge, {});
    await registration.ready;
    registration.dispose();

    expect(registration.supported).toBe(false);
    expect(bridge.presentToolActivity).not.toHaveBeenCalled();
    for (const method of Object.values(api)) expect(method).not.toHaveBeenCalled();
  });

  it("aborts partial registrations when browser registration rejects", async () => {
    const { modelContext, registrations } = createModelContext(async ({ tool }) => {
      if (tool.name === "run_pour_rehearsal") throw new Error("registration failed");
    });
    const registration = registerSiteTools(createApi(), createBridge(), { modelContext });

    await expect(registration.ready).rejects.toThrow("registration failed");
    if (!registration.supported) throw new Error("Expected WebMCP support");
    expect(registration.signal.aborted).toBe(true);
    expect(registrations.every(({ options }) => options?.signal?.aborted)).toBe(true);
  });

  it("keeps representative compact results within the 1.5K output budget", () => {
    const rehearsalResult: SiteToolResult = {
      ok: true,
      status: "simulated",
      summary: "Candidate removes both critical conflicts and cuts queue time.",
      rehearsal_id: "reh-12",
      world_revision: 4,
      plan_revision: 2,
      proposal_revision: 3,
      metrics: {
        conflicts: 1,
        critical_conflicts: 0,
        blockage_second: 18,
        reversing_count: 2,
        queue_second: 240,
        worker_vehicle_clearance_mm: 4_200,
        crane_zone_violations: 0,
        average_turnaround_second: 780,
      },
      baseline_delta: {
        conflicts: -4,
        queue_second: -510,
        reversing_count: -3,
        average_turnaround_second: -225,
      },
      events: [
        {
          event_id: "evt-7",
          kind: "worker_vehicle_proximity",
          severity: "warning",
          start_second: 1_140,
          duration_second: 18,
        },
      ],
    };

    expect(JSON.stringify(rehearsalResult).length).toBeLessThanOrEqual(
      SITE_TOOL_OUTPUT_BUDGET_CHARS,
    );
  });
});

describe("site tool inspector normalisation", () => {
  it("normalises object and Chrome string schemas without throwing", () => {
    const schema = SITE_TOOL_INPUT_SCHEMAS.read_site_state;
    expect(normalizeSiteToolSchema(schema)).toEqual({
      input_schema: schema,
      schema_source: "object",
    });
    expect(normalizeSiteToolSchema(JSON.stringify(schema))).toEqual({
      input_schema: schema,
      schema_source: "json_string",
    });
    expect(normalizeSiteToolSchema("not json")).toEqual({ schema_source: "invalid_json" });
    expect(normalizeSiteToolSchema("[]")).toEqual({ schema_source: "invalid_json" });
  });

  it("filters non-site tools and preserves schema parse status for the inspector", async () => {
    expect(
      normalizeRegisteredSiteTool({
        name: "unrelated_tool",
        title: "Unrelated",
        description: "Not part of Shiftscape",
      }),
    ).toBeUndefined();

    const getTools = vi.fn(async () => [
      {
        name: "read_shift_briefing",
        title: "Read briefing",
        description: "Read it",
        inputSchema: "{bad",
      },
      {
        name: "read_site_state",
        title: "Read state",
        description: "Read it",
        inputSchema: JSON.stringify(SITE_TOOL_INPUT_SCHEMAS.read_site_state),
        annotations: { readOnlyHint: true, untrustedContentHint: true },
      },
      {
        name: "other_tool",
        title: "Other",
        description: "Ignore it",
        inputSchema: {},
      },
    ]);

    const tools = await getNormalizedSiteTools({ getTools } as unknown as Pick<
      WebMCP.ModelContext,
      "getTools"
    >);

    expect(tools.map((tool) => tool.name)).toEqual(["read_site_state", "read_shift_briefing"]);
    expect(tools[0]).toMatchObject({
      schema_source: "json_string",
      input_schema: SITE_TOOL_INPUT_SCHEMAS.read_site_state,
    });
    expect(tools[1]).toMatchObject({ schema_source: "invalid_json" });
  });
});
