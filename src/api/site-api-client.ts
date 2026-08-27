import type {
  AskFieldQuestionInput,
  CreatePourProposalInput,
  FocusRehearsalEventInput,
  InspectMovementGraphInput,
  ReadShiftBriefingInput,
  ReadSiteStateInput,
  RequestPlanReviewInput,
  RevisePourProposalInput,
  RunPourRehearsalInput,
  RunRobustnessRehearsalInput,
  SitePageContext,
  SiteToolApi,
  SiteToolRequestOptions,
  SiteToolResult,
  UndoAgentChangeInput,
} from "../webmcp/site-contracts.js";
import { SITE_TOOL_OUTPUT_BUDGET_CHARS } from "../webmcp/site-contracts.js";
import {
  type ApplyHumanWorldEventInput,
  type HumanAnswerFieldQuestionInput,
  type HumanApprovePlanInput,
  type HumanExactUndoInput,
  type SiteApiClientOptions,
  type SiteApiFailure,
  type SiteFullContextResponse,
  type SiteRoomChangedMessage,
  type SiteStreamOptions,
  HUMAN_SITE_CAPABILITY_HEADER,
  HUMAN_SITE_STREAM_PROTOCOL_PREFIX,
  isSiteApiFailure,
  isSiteApiSuccess,
  isSiteFullContextResponse,
} from "./site-contracts.js";

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error !== null && typeof error === "object" && Reflect.get(error, "name") === "AbortError")
  );
}

function boundedFailure(
  errorCode: string,
  summary: string,
  retryable: boolean,
  httpStatus?: number,
): SiteApiFailure {
  return {
    ok: false,
    status: "error",
    summary,
    error_code: errorCode,
    retryable,
    ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
  };
}

function appendExactRevisions(
  query: URLSearchParams,
  input: { readonly expected_world_revision: number; readonly expected_plan_revision: number },
): void {
  query.set("expected_world_revision", String(input.expected_world_revision));
  query.set("expected_plan_revision", String(input.expected_plan_revision));
}

function appendPageContext(query: URLSearchParams, context: SitePageContext | undefined): void {
  if (context === undefined) return;
  query.set("page_timeline_second", String(context.timeline_second));
  query.set("page_visible_layer", context.visible_layer);
  if (context.selection !== undefined) {
    query.set("page_selection_id", context.selection.id);
    query.set("page_selection_kind", context.selection.kind);
  }
  if (context.selected_ground_region_id !== undefined) {
    query.set("page_ground_region_id", context.selected_ground_region_id);
  }
  if (context.focused_conflict_id !== undefined) {
    query.set("page_conflict_id", context.focused_conflict_id);
  }
}

export class SiteApiClient implements SiteToolApi {
  readonly #roomPath: string;
  readonly #fetch: NonNullable<SiteApiClientOptions["fetch"]>;
  readonly #webSocket: NonNullable<SiteApiClientOptions["webSocket"]>;
  readonly #humanCapability: string | undefined;

  constructor(options: SiteApiClientOptions) {
    const basePath = trimTrailingSlash(options.basePath ?? "/api/site-rooms");
    this.#roomPath = `${basePath}/${encodeURIComponent(options.roomId)}`;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#webSocket =
      options.webSocket ??
      ((url, protocols) =>
        protocols === undefined
          ? new WebSocket(url)
          : new WebSocket(url, typeof protocols === "string" ? protocols : [...protocols]));
    this.#humanCapability = options.humanCapability;
  }

  async readSiteState(
    input: ReadSiteStateInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    const query = new URLSearchParams();
    if (input.known_world_revision !== undefined) {
      query.set("known_world_revision", String(input.known_world_revision));
    }
    if (input.known_plan_revision !== undefined) {
      query.set("known_plan_revision", String(input.known_plan_revision));
    }
    for (const section of input.include ?? []) query.append("include", section);
    for (const objectId of input.object_ids ?? []) query.append("object_id", objectId);
    appendPageContext(query, input.page_context);
    return this.requestCompact(this.#withQuery("/context", query), options);
  }

  inspectMovementGraph(
    input: InspectMovementGraphInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    const query = new URLSearchParams({ anchor: input.anchor });
    appendExactRevisions(query, input);
    if (input.node_id !== undefined) query.set("node_id", input.node_id);
    if (input.max_hops !== undefined) query.set("max_hops", String(input.max_hops));
    appendPageContext(query, input.page_context);
    return this.requestCompact(this.#withQuery("/movement-graph", query), options);
  }

  createPourProposal(
    input: CreatePourProposalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/proposals/create", options, input);
  }

  revisePourProposal(
    input: RevisePourProposalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/proposals/revise", options, input);
  }

  runPourRehearsal(
    input: RunPourRehearsalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/rehearsals/run", options, input);
  }

  runRobustnessRehearsal(
    input: RunRobustnessRehearsalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/rehearsals/robustness", options, input);
  }

  askFieldQuestion(
    input: AskFieldQuestionInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/field-questions", options, input);
  }

  focusRehearsalEvent(
    input: FocusRehearsalEventInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    const query = new URLSearchParams({
      rehearsal_id: input.rehearsal_id,
      event_id: input.event_id,
    });
    appendExactRevisions(query, input);
    appendPageContext(query, input.page_context);
    return this.requestCompact(this.#withQuery("/rehearsals/events/focus", query), options);
  }

  requestPlanReview(
    input: RequestPlanReviewInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/reviews/request", options, input);
  }

  readShiftBriefing(
    input: ReadShiftBriefingInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    const query = new URLSearchParams();
    appendExactRevisions(query, input);
    appendPageContext(query, input.page_context);
    if (input.format !== undefined) query.set("format", input.format);
    return this.requestCompact(this.#withQuery("/briefing", query), options);
  }

  undoAgentChange(
    input: UndoAgentChangeInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.requestCompact("/proposals/undo", options, input);
  }

  readFullContext(
    input: ReadSiteStateInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteFullContextResponse> {
    const query = new URLSearchParams();
    if (input.known_world_revision !== undefined) {
      query.set("known_world_revision", String(input.known_world_revision));
    }
    if (input.known_plan_revision !== undefined) {
      query.set("known_plan_revision", String(input.known_plan_revision));
    }
    for (const section of input.include ?? []) query.append("include", section);
    for (const objectId of input.object_ids ?? []) query.append("object_id", objectId);
    return this.#requestFull(this.#withQuery("/context/full", query), options);
  }

  readVisualContext(
    input: ReadSiteStateInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteFullContextResponse> {
    const query = new URLSearchParams();
    if (input.known_world_revision !== undefined) {
      query.set("known_world_revision", String(input.known_world_revision));
    }
    if (input.known_plan_revision !== undefined) {
      query.set("known_plan_revision", String(input.known_plan_revision));
    }
    return this.#requestFull(this.#withQuery("/context/visual", query), options);
  }

  streamUrl(): string {
    const fallbackBase = "http://localhost/";
    const base =
      typeof globalThis.location === "undefined" ? fallbackBase : globalThis.location.href;
    const url = new URL(`${this.#roomPath}/stream`, base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  }

  connect(
    onMessage: (message: SiteRoomChangedMessage) => void,
    options: SiteStreamOptions,
  ): WebSocket {
    if (options.signal.aborted) {
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    const protocols =
      this.#humanCapability === undefined
        ? undefined
        : [`${HUMAN_SITE_STREAM_PROTOCOL_PREFIX}${this.#humanCapability}`];
    const socket = this.#webSocket(this.streamUrl(), protocols);
    const abort = () => socket.close(1000, "Site room subscription cancelled.");
    options.signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("close", () => options.signal.removeEventListener("abort", abort), {
      once: true,
    });
    socket.addEventListener("message", (event) => {
      let value: unknown;
      try {
        value = JSON.parse(String(event.data));
      } catch {
        options.onError?.(
          boundedFailure(
            "invalid_stream_message",
            "The site room sent an invalid realtime update.",
            false,
          ),
        );
        return;
      }
      if (
        value !== null &&
        typeof value === "object" &&
        Reflect.get(value, "type") === "room_changed" &&
        Number.isSafeInteger(Reflect.get(value, "world_revision")) &&
        Number(Reflect.get(value, "world_revision")) >= 1 &&
        Number.isSafeInteger(Reflect.get(value, "plan_revision")) &&
        Number(Reflect.get(value, "plan_revision")) >= 1 &&
        typeof Reflect.get(value, "operation_id") === "string" &&
        String(Reflect.get(value, "operation_id")).length > 0
      ) {
        onMessage(value as SiteRoomChangedMessage);
      } else {
        options.onError?.(
          boundedFailure(
            "invalid_stream_message",
            "The site room sent an invalid realtime update.",
            false,
          ),
        );
      }
    });
    socket.addEventListener("error", () => {
      if (!options.signal.aborted) {
        options.onError?.(
          boundedFailure(
            "stream_network_error",
            "The site room realtime connection was interrupted.",
            true,
          ),
        );
      }
    });
    return socket;
  }

  async requestCompact(
    path: string,
    options: SiteToolRequestOptions,
    body?: object,
  ): Promise<SiteToolResult> {
    const response = await this.#requestJson(path, options, body);
    if (isSiteApiSuccess(response.value) || isSiteApiFailure(response.value)) {
      if (JSON.stringify(response.value).length <= SITE_TOOL_OUTPUT_BUDGET_CHARS) {
        return response.value;
      }
      return boundedFailure(
        "response_too_large",
        "The site room returned an oversized agent result. Read one narrower context scope.",
        false,
      );
    }
    return boundedFailure(
      "invalid_server_response",
      "The site room returned an invalid response.",
      false,
      response.httpStatus,
    );
  }

  async #requestFull(
    path: string,
    options: SiteToolRequestOptions,
  ): Promise<SiteFullContextResponse> {
    const response = await this.#requestJson(path, options);
    if (isSiteFullContextResponse(response.value)) return response.value;
    return boundedFailure(
      "invalid_server_response",
      "The site room returned an invalid full-context response.",
      false,
      response.httpStatus,
    );
  }

  async #requestJson(
    path: string,
    options: SiteToolRequestOptions,
    body?: object,
  ): Promise<{ readonly value: unknown; readonly httpStatus?: number }> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#roomPath}${path}`, {
        method: body === undefined ? "GET" : "POST",
        signal: options.signal,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(this.#humanCapability === undefined
            ? {}
            : { [HUMAN_SITE_CAPABILITY_HEADER]: this.#humanCapability }),
        },
        ...(body === undefined
          ? {}
          : {
              body: JSON.stringify(body),
            }),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (options.signal.aborted) {
        throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
      }
      return {
        value: boundedFailure(
          "network_error",
          "The site room could not be reached. Retry after connectivity is restored.",
          true,
        ),
      };
    }

    try {
      return { value: await response.json(), httpStatus: response.status };
    } catch {
      return {
        value: undefined,
        httpStatus: response.status,
      };
    }
  }

  #withQuery(path: string, query: URLSearchParams): string {
    return query.size === 0 ? path : `${path}?${query.toString()}`;
  }
}

export class HumanSiteApiClient {
  readonly #client: SiteApiClient;

  constructor(options: SiteApiClientOptions) {
    this.#client = new SiteApiClient(options);
  }

  claimAccess(
    _input: Record<string, never>,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.#request("/human/claim", {}, options);
  }

  readFullContext(
    input: ReadSiteStateInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteFullContextResponse> {
    return this.#client.readFullContext(input, options);
  }

  connect(
    onMessage: (message: SiteRoomChangedMessage) => void,
    options: SiteStreamOptions,
  ): WebSocket {
    return this.#client.connect(onMessage, options);
  }

  applyLockedWorldEvent(
    input: ApplyHumanWorldEventInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.#request("/human/world-events", input, options);
  }

  answerFieldQuestion(
    input: HumanAnswerFieldQuestionInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.#request("/human/field-questions/answer", input, options);
  }

  approvePlan(
    input: HumanApprovePlanInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult> {
    return this.#request("/human/approvals", input, options);
  }

  undo(input: HumanExactUndoInput, options: SiteToolRequestOptions): Promise<SiteToolResult> {
    return this.#request("/human/undo", input, options);
  }

  #request(path: string, body: object, options: SiteToolRequestOptions): Promise<SiteToolResult> {
    return this.#client.requestCompact(path, options, body);
  }
}
