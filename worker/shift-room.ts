import { DurableObject } from "cloudflare:workers";
import { ZodError, type z } from "zod";

import {
  cedarPointAuthorityPolicy,
  cedarPointDock3Closure,
  cedarPointPlanningAgent,
  cedarPointSystemActor,
  cedarPointSupervisor,
  createCedarPointDemoEngine,
} from "../src/demo/cedarPoint.js";
import { digestPlanRevision, ShiftEngine, type DomainResult } from "../src/domain/engine.js";
import { sha256Hex } from "../src/domain/immutability.js";
import { describeProtectedTaskObligations } from "../src/domain/protected-obligations.js";
import type { EngineState } from "../src/domain/schemas.js";
import type { ApiError, RoomInvocation, RoomRpcResponse } from "./contracts.js";
import { applyPlanChanges, mapPlanProposal, mapSimulationScenario } from "./domain-adapter.js";
import { toJsonObject, type JsonObject } from "./json.js";
import {
  AttachEvidenceBodySchema,
  CompleteCheckpointBodySchema,
  DemoDock3BodySchema,
  GrantApprovalBodySchema,
  InspectConflictsBodySchema,
  OperationIdSchema,
  ProposePlanBodySchema,
  ReadBriefingBodySchema,
  ReadContextInputSchema,
  RequestApprovalBodySchema,
  ResetRoomBodySchema,
  RevisePlanBodySchema,
  RunSimulationBodySchema,
  UndoPlanBodySchema,
  VerifyAssumptionBodySchema,
} from "./room-schemas.js";

interface StoredOperationRow {
  readonly [key: string]: SqlStorageValue;
  readonly payload_hash: string;
  readonly response_status: number;
  readonly response_json: string;
}

interface StoredStateRow {
  readonly [key: string]: SqlStorageValue;
  readonly state_json: string;
}

interface MutationMetadata {
  readonly occurredAt: string;
  readonly payloadHash: string;
}

type OperationBody = { readonly operation_id: string };
type CommandResult<T> = DomainResult<T> | { readonly ok: false; readonly error: ApiError };

const allContextSections = ["activity", "assumptions", "gates", "plan", "world"] as const;

function statusForError(error: ApiError): number {
  switch (error.code) {
    case "not_found":
      return 404;
    case "human_approval_required":
    case "human_verification_required":
    case "undo_not_permitted":
    case "actor_not_authorized":
      return 403;
    case "revision_conflict":
    case "plan_stale":
    case "approval_request_stale":
    case "already_approved":
    case "target_change_mismatch":
    case "idempotency_conflict":
    case "plan_digest_mismatch":
      return 409;
    case "approval_required":
    case "rehearsal_required":
      return 428;
    case "validation_failed":
    case "invalid_operation":
    case "plan_lifecycle_violation":
    case "protected_obligation_violation":
    case "plan_not_ready":
    case "no_reversible_change":
      return 422;
    default:
      return 400;
  }
}

function asApiError(error: object): ApiError {
  return error as ApiError;
}

function operationIdFrom(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const parsed = OperationIdSchema.safeParse(Reflect.get(input, "operation_id"));
  return parsed.success ? parsed.data : undefined;
}

function validationError(error: z.ZodError): ApiError {
  return {
    code: "validation_failed",
    issues: error.issues.map((issue) => ({
      path: issue.path.map((segment) =>
        typeof segment === "symbol" ? (segment.description ?? "") : segment,
      ),
      message: issue.message,
    })),
  };
}

function exactRevisionError(
  engine: ShiftEngine,
  expectedWorldRevision: number,
  expectedPlanRevision: number,
): ApiError | undefined {
  if (engine.world.revision !== expectedWorldRevision) {
    return {
      code: "revision_conflict",
      resource: "world",
      expected: expectedWorldRevision,
      actual: engine.world.revision,
    };
  }
  if (engine.plan.revision !== expectedPlanRevision) {
    return {
      code: "revision_conflict",
      resource: "plan",
      expected: expectedPlanRevision,
      actual: engine.plan.revision,
    };
  }
  return undefined;
}

function parseStoredBody(serialized: string): JsonObject {
  const parsed: unknown = JSON.parse(serialized);
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error("Stored operation response is not a JSON object.");
  }
  return toJsonObject(parsed);
}

export class ShiftRoom extends DurableObject<Env> {
  #tail: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void this.ctx.blockConcurrencyWhile(async () => {
      this.migrateSchema();
    });
  }

  private migrateSchema(): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
          id INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      const applied = this.ctx.storage.sql
        .exec<{ readonly id: number }>("SELECT id FROM _sql_schema_migrations WHERE id = 1")
        .toArray();
      if (applied.length > 0) return;

      this.ctx.storage.sql.exec(`
        CREATE TABLE room_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          state_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE operations (
          operation_id TEXT PRIMARY KEY,
          payload_hash TEXT NOT NULL,
          response_status INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      this.ctx.storage.sql.exec(
        "INSERT INTO _sql_schema_migrations (id, applied_at) VALUES (1, ?)",
        new Date().toISOString(),
      );
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#tail.then(operation, operation);
    this.#tail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private persistState(state: EngineState, occurredAt: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO room_state (singleton, state_json, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`,
      JSON.stringify(state),
      occurredAt,
    );
  }

  private readOperation(operationId: string): StoredOperationRow | undefined {
    return this.ctx.storage.sql
      .exec<StoredOperationRow>(
        `SELECT payload_hash, response_status, response_json
         FROM operations WHERE operation_id = ?`,
        operationId,
      )
      .toArray()[0];
  }

  private insertOperation(
    operationId: string,
    payloadHash: string,
    response: RoomRpcResponse,
    occurredAt: string,
  ): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO operations
       (operation_id, payload_hash, response_status, response_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      operationId,
      payloadHash,
      response.status,
      JSON.stringify(response.body),
      occurredAt,
    );
  }

  private async loadEngine(): Promise<ShiftEngine> {
    const row = this.ctx.storage.sql
      .exec<StoredStateRow>("SELECT state_json FROM room_state WHERE singleton = 1")
      .toArray()[0];

    if (!row) {
      const engine = createCedarPointDemoEngine();
      this.ctx.storage.transactionSync(() => {
        this.persistState(engine.exportState(), new Date().toISOString());
      });
      return engine;
    }

    const serialized: unknown = JSON.parse(row.state_json);
    const hydrated = await ShiftEngine.hydrate(serialized, cedarPointAuthorityPolicy);
    if (!hydrated.ok) {
      throw new Error(`Persisted room state failed hydration: ${hydrated.error.code}`);
    }
    return hydrated.value;
  }

  private contextHead(engine: ShiftEngine): JsonObject {
    const assessment = engine.assessPlan();
    return toJsonObject({
      worldRevision: engine.world.revision,
      planRevision: engine.plan.revision,
      planWorldRevision: engine.plan.worldRevision,
      assessmentStatus: assessment.status,
    });
  }

  private async projectContext(
    roomId: string,
    engine: ShiftEngine,
    input: z.infer<typeof ReadContextInputSchema> = {},
  ): Promise<JsonObject> {
    const sections = new Set(input.include ?? allContextSections);
    const assessment = engine.assessPlan();
    const currentApprovalRequest = [...engine.approvalRequests]
      .reverse()
      .find(
        (request) =>
          request.worldRevision === engine.world.revision &&
          request.planRevision === engine.plan.revision,
      );
    const currentApproval = [...engine.approvals]
      .reverse()
      .find(
        (approval) =>
          approval.worldRevision === engine.world.revision &&
          approval.planRevision === engine.plan.revision,
      );
    const latestRehearsalArtifact = [...engine.rehearsalHistory]
      .reverse()
      .find(
        (artifact) =>
          artifact.worldRevision === engine.world.revision &&
          artifact.planRevision === engine.plan.revision,
      );
    const worldUnchanged = input.known_world_revision === engine.world.revision;
    const baselinePlan = engine.planHistory[0]?.snapshot;
    const baselineWorld = engine.worldHistory[0]?.snapshot;

    return toJsonObject({
      ok: true,
      roomId,
      worldRevision: engine.world.revision,
      planRevision: engine.plan.revision,
      planWorldRevision: engine.plan.worldRevision,
      planDigest: await digestPlanRevision(engine.plan),
      assessment,
      rehearsalPolicy: engine.rehearsalPolicy,
      ...(sections.has("world")
        ? worldUnchanged
          ? { worldUnchanged: true }
          : { world: engine.world }
        : {}),
      ...(sections.has("plan")
        ? {
            plan: engine.plan,
            protectedTaskObligations:
              baselinePlan && baselineWorld
                ? describeProtectedTaskObligations(baselinePlan, baselineWorld)
                : [],
          }
        : {}),
      ...(sections.has("assumptions") ? { assumptions: engine.plan.snapshot.assumptions } : {}),
      ...(sections.has("gates")
        ? {
            latestReversibleChange: engine.getLatestReversiblePlanChange(),
            latestRehearsalArtifact,
            approvalRequest: currentApprovalRequest,
            approval: currentApproval,
          }
        : {}),
      ...(sections.has("activity") ? { activity: engine.activityLedger.slice(-25) } : {}),
    });
  }

  private failureResponse(
    engine: ShiftEngine,
    error: ApiError,
    operationId?: string,
  ): RoomRpcResponse {
    return {
      status: statusForError(error),
      body: toJsonObject({
        ok: false,
        ...(operationId === undefined ? {} : { operationId }),
        error,
        context: this.contextHead(engine),
      }),
    };
  }

  private validationResponse(error: ApiError, operationId?: string): RoomRpcResponse {
    return {
      status: 400,
      body: toJsonObject({
        ok: false,
        ...(operationId === undefined ? {} : { operationId }),
        error,
      }),
    };
  }

  private replayOrConflict(operationId: string, payloadHash: string): RoomRpcResponse | undefined {
    const stored = this.readOperation(operationId);
    if (!stored) return undefined;
    if (stored.payload_hash === payloadHash) {
      return {
        status: stored.response_status,
        body: parseStoredBody(stored.response_json),
      };
    }
    return {
      status: 409,
      body: toJsonObject({
        ok: false,
        operationId,
        error: {
          code: "idempotency_conflict",
          message: "The operation_id was already used for a different payload.",
        },
      }),
    };
  }

  private async executeMutation<T extends OperationBody>(
    invocation: RoomInvocation,
    schema: z.ZodType<T>,
    command: (
      engine: ShiftEngine,
      input: T,
      metadata: MutationMetadata,
    ) => Promise<CommandResult<unknown>> | CommandResult<unknown>,
  ): Promise<RoomRpcResponse> {
    const operationId = operationIdFrom(invocation.body);
    if (!operationId) {
      const parsed = schema.safeParse(invocation.body);
      return this.validationResponse(
        parsed.success
          ? { code: "validation_failed", issues: [{ path: ["operation_id"], message: "Required" }] }
          : validationError(parsed.error),
      );
    }

    const payloadHash = await sha256Hex({ route: invocation.route, body: invocation.body });
    const replay = this.replayOrConflict(operationId, payloadHash);
    if (replay) return replay;

    const parsed = schema.safeParse(invocation.body);
    if (!parsed.success) {
      const response = this.validationResponse(validationError(parsed.error), operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, payloadHash, response, new Date().toISOString());
      });
      return response;
    }

    const engine = await this.loadEngine();
    const beforeState = JSON.stringify(engine.exportState());
    const occurredAt = new Date().toISOString();
    let result: CommandResult<unknown>;
    try {
      result = await command(engine, parsed.data, { occurredAt, payloadHash });
    } catch (error) {
      if (!(error instanceof ZodError)) throw error;
      const response = this.validationResponse(validationError(error), operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, payloadHash, response, occurredAt);
      });
      return response;
    }

    if (!result.ok) {
      const response = this.failureResponse(engine, asApiError(result.error), operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, payloadHash, response, occurredAt);
      });
      return response;
    }

    const state = engine.exportState();
    const stateChanged = JSON.stringify(state) !== beforeState;
    if (stateChanged) {
      const validated = await ShiftEngine.hydrate(state, cedarPointAuthorityPolicy);
      if (!validated.ok) {
        console.error(
          JSON.stringify({
            event: "invalid_state_transition_rejected",
            errorCode: validated.error.code,
          }),
        );
        const response: RoomRpcResponse = {
          status: 500,
          body: toJsonObject({
            ok: false,
            operationId,
            error: {
              code: "internal_state_invalid",
              message: "The room refused an invalid state transition before persistence.",
            },
          }),
        };
        this.ctx.storage.transactionSync(() => {
          this.insertOperation(operationId, payloadHash, response, occurredAt);
        });
        return response;
      }
    }
    const context = await this.projectContext(invocation.roomId, engine);
    const response: RoomRpcResponse = {
      status: 200,
      body: toJsonObject({
        ok: true,
        operationId,
        result: result.value,
        context,
      }),
    };

    this.ctx.storage.transactionSync(() => {
      if (stateChanged) this.persistState(state, occurredAt);
      this.insertOperation(operationId, payloadHash, response, occurredAt);
    });

    if (stateChanged) {
      this.broadcastChange(engine, operationId);
    }

    return response;
  }

  private broadcastChange(engine: ShiftEngine, operationId: string): void {
    const message = JSON.stringify({
      type: "room_changed",
      world_revision: engine.world.revision,
      plan_revision: engine.plan.revision,
      operation_id: operationId,
    });

    for (const webSocket of this.ctx.getWebSockets()) {
      try {
        webSocket.send(message);
      } catch {
        webSocket.close(1011, "Unable to deliver room update.");
      }
    }
  }

  private async executeReset(invocation: RoomInvocation, body: unknown): Promise<RoomRpcResponse> {
    const operationId = operationIdFrom(body);
    if (!operationId) {
      const parsed = ResetRoomBodySchema.safeParse(body);
      return this.validationResponse(
        parsed.success
          ? { code: "validation_failed", issues: [{ path: ["operation_id"], message: "Required" }] }
          : validationError(parsed.error),
      );
    }
    const payloadHash = await sha256Hex({ route: invocation.route, body });
    const replay = this.replayOrConflict(operationId, payloadHash);
    if (replay) return replay;
    const parsed = ResetRoomBodySchema.safeParse(body);
    if (!parsed.success) {
      const response = this.validationResponse(validationError(parsed.error), operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, payloadHash, response, new Date().toISOString());
      });
      return response;
    }

    const current = await this.loadEngine();
    const stale = exactRevisionError(
      current,
      parsed.data.expected_world_revision,
      parsed.data.expected_plan_revision,
    );
    if (stale) {
      const response = this.failureResponse(current, stale, operationId);
      this.ctx.storage.transactionSync(() => {
        this.insertOperation(operationId, payloadHash, response, new Date().toISOString());
      });
      return response;
    }

    const occurredAt = new Date().toISOString();
    const engine = createCedarPointDemoEngine();
    const context = await this.projectContext(invocation.roomId, engine);
    const response: RoomRpcResponse = {
      status: 200,
      body: toJsonObject({ ok: true, operationId, result: { reset: true }, context }),
    };

    this.ctx.storage.transactionSync(() => {
      this.persistState(engine.exportState(), occurredAt);
      this.insertOperation(operationId, payloadHash, response, occurredAt);
    });
    this.broadcastChange(engine, operationId);
    return response;
  }

  private async readContext(invocation: RoomInvocation): Promise<RoomRpcResponse> {
    const parsed = ReadContextInputSchema.safeParse(invocation.body);
    if (!parsed.success) {
      return this.validationResponse(validationError(parsed.error));
    }
    const engine = await this.loadEngine();
    return {
      status: 200,
      body: await this.projectContext(invocation.roomId, engine, parsed.data),
    };
  }

  private async inspectConflicts(invocation: RoomInvocation): Promise<RoomRpcResponse> {
    const parsed = InspectConflictsBodySchema.safeParse(invocation.body);
    if (!parsed.success) return this.validationResponse(validationError(parsed.error));
    const engine = await this.loadEngine();
    const stale = exactRevisionError(
      engine,
      parsed.data.expected_world_revision,
      parsed.data.expected_plan_revision,
    );
    if (stale) return this.failureResponse(engine, stale);

    const assessment = engine.assessPlan();
    return {
      status: 200,
      body: toJsonObject({
        ok: true,
        worldRevision: engine.world.revision,
        planRevision: engine.plan.revision,
        status: assessment.status,
        conflicts: assessment.conflicts,
      }),
    };
  }

  private async readBriefing(invocation: RoomInvocation): Promise<RoomRpcResponse> {
    const parsed = ReadBriefingBodySchema.safeParse(invocation.body);
    if (!parsed.success) return this.validationResponse(validationError(parsed.error));
    const engine = await this.loadEngine();
    const result = await engine.generateBriefing({
      expectedWorldRevision: parsed.data.expected_world_revision,
      expectedPlanRevision: parsed.data.expected_plan_revision,
    });
    if (!result.ok) return this.failureResponse(engine, asApiError(result.error));

    return {
      status: 200,
      body: toJsonObject({
        ok: true,
        result:
          parsed.data.format === "text"
            ? { renderedText: result.value.renderedText }
            : result.value,
      }),
    };
  }

  async invoke(invocation: RoomInvocation): Promise<RoomRpcResponse> {
    return this.enqueue(async () => {
      switch (invocation.route) {
        case "read_context":
          return this.readContext(invocation);
        case "inspect_conflicts":
          return this.inspectConflicts(invocation);
        case "read_briefing":
          return this.readBriefing(invocation);
        case "propose_plan":
          return this.executeMutation(invocation, ProposePlanBodySchema, (engine, input, meta) =>
            engine.replacePlan({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointPlanningAgent,
              occurredAt: meta.occurredAt,
              plan: mapPlanProposal(input.plan, engine.plan.snapshot),
              reason: input.reason,
            }),
          );
        case "human_replace_plan":
          return this.executeMutation(invocation, ProposePlanBodySchema, (engine, input, meta) =>
            engine.replacePlan({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointSupervisor,
              occurredAt: meta.occurredAt,
              plan: mapPlanProposal(input.plan, engine.plan.snapshot),
              reason: input.reason,
            }),
          );
        case "human_undo_plan":
          return this.executeMutation(invocation, UndoPlanBodySchema, (engine, input, meta) =>
            engine.undoLatest({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointSupervisor,
              occurredAt: meta.occurredAt,
              targetChangeId: input.target_change_id,
            }),
          );
        case "revise_plan":
          return this.executeMutation(invocation, RevisePlanBodySchema, (engine, input, meta) =>
            engine.replacePlan({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointPlanningAgent,
              occurredAt: meta.occurredAt,
              plan: applyPlanChanges(engine.plan.snapshot, input.changes),
              reason: input.reason,
            }),
          );
        case "run_simulation":
          return this.executeMutation(
            invocation,
            RunSimulationBodySchema,
            async (engine, input, meta) =>
              engine.rehearse({
                expectedWorldRevision: input.expected_world_revision,
                expectedPlanRevision: input.expected_plan_revision,
                scenario: mapSimulationScenario(input),
                seed: input.seed,
                actor: cedarPointPlanningAgent,
                occurredAt: meta.occurredAt,
              }),
          );
        case "attach_evidence":
          return this.executeMutation(invocation, AttachEvidenceBodySchema, (engine, input, meta) =>
            engine.attachAssumptionEvidence({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointPlanningAgent,
              occurredAt: meta.occurredAt,
              assumptionId: input.assumption_id,
              evidence: {
                id: `evidence-${meta.payloadHash.slice(0, 20)}`,
                summary: input.evidence_summary,
                ...(input.source_uri === undefined ? {} : { sourceUri: input.source_uri }),
              },
            }),
          );
        case "undo_plan":
          return this.executeMutation(invocation, UndoPlanBodySchema, (engine, input, meta) =>
            engine.undoLatest({
              expectedWorldRevision: input.expected_world_revision,
              expectedPlanRevision: input.expected_plan_revision,
              actor: cedarPointPlanningAgent,
              occurredAt: meta.occurredAt,
              targetChangeId: input.target_change_id,
            }),
          );
        case "request_approval":
          return this.executeMutation(
            invocation,
            RequestApprovalBodySchema,
            async (engine, input, meta) => {
              const stale = exactRevisionError(
                engine,
                input.expected_world_revision,
                input.expected_plan_revision,
              );
              if (stale) return { ok: false, error: stale };
              const digest = await digestPlanRevision(engine.plan);
              if (digest !== input.plan_digest) {
                return {
                  ok: false,
                  error: {
                    code: "plan_digest_mismatch",
                    expected: digest,
                    supplied: input.plan_digest,
                  },
                };
              }
              return engine.requestApproval({
                expectedWorldRevision: input.expected_world_revision,
                expectedPlanRevision: input.expected_plan_revision,
                actor: cedarPointPlanningAgent,
                occurredAt: meta.occurredAt,
                note: input.note,
              });
            },
          );
        case "human_verify_assumption":
          return this.executeMutation(
            invocation,
            VerifyAssumptionBodySchema,
            (engine, input, meta) =>
              engine.verifyAssumption({
                expectedWorldRevision: input.expected_world_revision,
                expectedPlanRevision: input.expected_plan_revision,
                actor: cedarPointSupervisor,
                occurredAt: meta.occurredAt,
                assumptionId: input.assumption_id,
                evidence: input.evidence,
              }),
          );
        case "human_complete_checkpoint":
          return this.executeMutation(
            invocation,
            CompleteCheckpointBodySchema,
            (engine, input, meta) =>
              engine.completeCheckpoint({
                expectedWorldRevision: input.expected_world_revision,
                expectedPlanRevision: input.expected_plan_revision,
                actor: cedarPointSupervisor,
                occurredAt: meta.occurredAt,
                checkpointId: input.checkpoint_id,
                evidence: input.evidence,
              }),
          );
        case "human_grant_approval":
          return this.executeMutation(
            invocation,
            GrantApprovalBodySchema,
            async (engine, input, meta) => {
              const stale = exactRevisionError(
                engine,
                input.expected_world_revision,
                input.expected_plan_revision,
              );
              if (stale) return { ok: false, error: stale };
              const digest = await digestPlanRevision(engine.plan);
              if (digest !== input.plan_digest) {
                return {
                  ok: false,
                  error: {
                    code: "plan_digest_mismatch",
                    expected: digest,
                    supplied: input.plan_digest,
                  },
                };
              }
              return engine.grantApproval({
                expectedWorldRevision: input.expected_world_revision,
                expectedPlanRevision: input.expected_plan_revision,
                actor: cedarPointSupervisor,
                occurredAt: meta.occurredAt,
                requestId: input.request_id,
                note: input.note,
              });
            },
          );
        case "demo_close_dock_3":
          return this.executeMutation(invocation, DemoDock3BodySchema, (engine, input, meta) => {
            const stale = exactRevisionError(
              engine,
              input.expected_world_revision,
              input.expected_plan_revision,
            );
            if (stale) return { ok: false, error: stale };
            return engine.applyWorldEvent({
              expectedWorldRevision: input.expected_world_revision,
              actor: cedarPointSystemActor,
              occurredAt: meta.occurredAt,
              event: cedarPointDock3Closure,
            });
          });
        case "human_reset":
          return this.executeReset(invocation, invocation.body);
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (
      !url.pathname.endsWith("/stream") ||
      request.method !== "GET" ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    ) {
      return new Response("Not found", { status: 404 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    if (!client || !server) {
      return new Response("WebSocket initialization failed", { status: 500 });
    }
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(): void {}

  webSocketClose(webSocket: WebSocket, code: number, reason: string): void {
    webSocket.close(code, reason);
  }
}
