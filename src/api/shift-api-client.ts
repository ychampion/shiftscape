import type {
  AttachShiftEvidenceInput,
  InspectConflictsInput,
  ProposeShiftPlanInput,
  ReadApprovedBriefingInput,
  ReadShiftContextInput,
  RequestShiftApprovalInput,
  ReviseShiftPlanInput,
  RunShiftSimulationInput,
  ShiftApi,
  ShiftApiRequestOptions,
  ShiftToolResult,
  UndoLastPlanChangeInput,
} from "../webmcp/contracts";
import { isRoomContextResponse, isShiftApiFailure, isShiftApiResponse } from "./contracts";
import type {
  RoomContextResponse,
  RoomResetResult,
  ShiftApiResponse,
  ShiftApprovalArtifact,
  ShiftPlanRevision,
  ShiftUndoResult,
  ShiftWorldRevision,
} from "./contracts";

type FetchImplementation = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ShiftApiClientOptions {
  readonly roomId: string;
  readonly basePath?: string;
  readonly fetch?: FetchImplementation;
}

export interface ExactMutationInput {
  readonly operation_id: string;
  readonly expected_world_revision: number;
  readonly expected_plan_revision: number;
}

export interface VerifyAssumptionInput extends ExactMutationInput {
  readonly assumption_id: string;
  readonly evidence: string;
}

export interface CompleteCheckpointInput extends ExactMutationInput {
  readonly checkpoint_id: string;
  readonly evidence: string;
}

export interface GrantApprovalInput extends ExactMutationInput {
  readonly request_id: string;
  readonly plan_digest: string;
  readonly note?: string;
}

function isShiftToolResult(value: unknown): value is ShiftToolResult {
  if (value === null || Array.isArray(value) || typeof value !== "object") return false;
  const ok = Reflect.get(value, "ok");
  return ok === true || (ok === false && isShiftApiFailure(value));
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export class ShiftApiClient implements ShiftApi {
  readonly #roomPath: string;
  readonly #fetch: FetchImplementation;

  constructor(options: ShiftApiClientOptions) {
    const basePath = trimTrailingSlash(options.basePath ?? "/api/rooms");
    this.#roomPath = `${basePath}/${encodeURIComponent(options.roomId)}`;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async request(
    path: string,
    options: ShiftApiRequestOptions,
    body?: object,
  ): Promise<ShiftToolResult> {
    const response = await this.#fetch(`${this.#roomPath}${path}`, {
      method: body === undefined ? "GET" : "POST",
      signal: options.signal,
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        error: {
          code: "invalid_server_response",
          http_status: response.status,
        },
      };
    }

    if (!isShiftToolResult(payload)) {
      return {
        ok: false,
        error: {
          code: "invalid_server_response",
          http_status: response.status,
        },
      };
    }
    return payload;
  }

  readShiftContext(
    input: ReadShiftContextInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request(this.contextPath(input), options);
  }

  async readContext(
    input: ReadShiftContextInput,
    options: ShiftApiRequestOptions,
  ): Promise<RoomContextResponse> {
    const response = await this.request(this.contextPath(input), options);
    if (isRoomContextResponse(response)) return response;

    return {
      ok: false,
      error: { code: "invalid_server_response" },
    };
  }

  private contextPath(input: ReadShiftContextInput): string {
    const query = new URLSearchParams();
    if (input.known_world_revision !== undefined) {
      query.set("known_world_revision", String(input.known_world_revision));
    }
    for (const section of input.include ?? []) query.append("include", section);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return `/context${suffix}`;
  }

  proposeShiftPlan(
    input: ProposeShiftPlanInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/plan/propose", options, input);
  }

  reviseShiftPlan(
    input: ReviseShiftPlanInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/plan/revise", options, input);
  }

  inspectConflicts(
    input: InspectConflictsInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/conflicts/inspect", options, input);
  }

  runShiftSimulation(
    input: RunShiftSimulationInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/simulations/run", options, input);
  }

  attachShiftEvidence(
    input: AttachShiftEvidenceInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/assumptions/evidence", options, input);
  }

  undoLastPlanChange(
    input: UndoLastPlanChangeInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/plan/undo", options, input);
  }

  requestShiftApproval(
    input: RequestShiftApprovalInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/approval-requests/request", options, input);
  }

  readApprovedBriefing(
    input: ReadApprovedBriefingInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult> {
    return this.request("/briefing/read", options, input);
  }
}

export class HumanShiftApiClient {
  readonly #client: ShiftApiClient;

  constructor(options: ShiftApiClientOptions) {
    this.#client = new ShiftApiClient(options);
  }

  replacePlan(
    input: ProposeShiftPlanInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftPlanRevision>> {
    return this.request("/human/plan/replace", input, options);
  }

  undoLastPlanChange(
    input: UndoLastPlanChangeInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftUndoResult>> {
    return this.request("/human/plan/undo", input, options);
  }

  verifyAssumption(
    input: VerifyAssumptionInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftPlanRevision>> {
    return this.request("/human/assumptions/verify", input, options);
  }

  completeCheckpoint(
    input: CompleteCheckpointInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftPlanRevision>> {
    return this.request("/human/checkpoints/complete", input, options);
  }

  grantApproval(
    input: GrantApprovalInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftApprovalArtifact>> {
    return this.request("/human/approvals/grant", input, options);
  }

  closeDock3(
    input: ExactMutationInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<ShiftWorldRevision>> {
    return this.request("/demo/dock-3/close", input, options);
  }

  reset(
    input: ExactMutationInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<RoomResetResult>> {
    return this.request("/human/reset", input, options);
  }

  private async request<TResult>(
    path: string,
    body: object,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftApiResponse<TResult>> {
    const response = await this.#client.request(path, options, body);
    if (isShiftApiResponse<TResult>(response)) return response;

    return {
      ok: false,
      error: { code: "invalid_server_response" },
    };
  }
}
