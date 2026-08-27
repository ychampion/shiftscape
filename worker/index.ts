import type { SiteJsonValue } from "../src/webmcp/site-contracts.js";
import {
  HUMAN_SITE_CAPABILITY_HEADER,
  HUMAN_SITE_STREAM_PROTOCOL_PREFIX,
} from "../src/api/site-contracts.js";
import {
  SITE_ROOM_HTTP_ROUTES,
  SITE_STREAM_ROLE_HEADER,
  type SiteRoomHttpMethod,
  type SiteRoomRouteName,
} from "./site-contracts.js";
import { SiteRoom, type SiteRoomRpcResponse } from "./site-room.js";
import {
  createSiteRoomHandle,
  roomHandleProvisioningReady,
  verifySiteRoomClaimBinding,
  verifySiteRoomHandle,
} from "./room-handle.js";
import {
  HumanClaimBodySchema,
  ProvisionSiteRoomBodySchema,
  SiteHumanCapabilitySchema,
  SiteRoomIdSchema,
} from "./site-room-schemas.js";

export { SiteRoom };

const MAX_SITE_REQUEST_BODY_BYTES = 64 * 1024;
const PROVISIONING_ACTION = "shiftscape_room";
const DEVELOPMENT_PROVISIONING_TOKEN = "local-development";

type StreamCredential =
  | { readonly role: "agent" }
  | { readonly role: "human"; readonly capability: string }
  | { readonly role: "invalid" };

function streamCredential(request: Request): StreamCredential {
  const header = request.headers.get("Sec-WebSocket-Protocol");
  if (header === null) return { role: "agent" };
  const protocols = header
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);
  if (protocols.length !== 1) return { role: "invalid" };
  const protocol = protocols[0] ?? "";
  if (!protocol.startsWith(HUMAN_SITE_STREAM_PROTOCOL_PREFIX)) return { role: "invalid" };
  const capability = SiteHumanCapabilitySchema.safeParse(
    protocol.slice(HUMAN_SITE_STREAM_PROTOCOL_PREFIX.length),
  );
  return capability.success ? { role: "human", capability: capability.data } : { role: "invalid" };
}

interface ShiftscapeEnv extends Env {
  readonly ROOM_HANDLE_SECRET?: string;
  readonly SHIFTSCAPE_PROVISIONING_MODE?: "development";
  readonly TURNSTILE_SITE_KEY?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
}

type SiteWireObject = { readonly [key: string]: SiteJsonValue };

interface ParsedSiteRoute {
  readonly roomId: string;
  readonly route: SiteRoomRouteName | "stream";
  readonly method: SiteRoomHttpMethod | "GET";
}

interface TurnstileVerification {
  readonly success?: boolean;
  readonly action?: string;
  readonly hostname?: string;
  readonly "error-codes"?: readonly string[];
}

const siteRouteByPath = new Map<
  string,
  readonly [SiteRoomRouteName | "stream", SiteRoomHttpMethod | "GET"]
>([
  ...Object.entries(SITE_ROOM_HTTP_ROUTES).map(
    ([route, contract]) =>
      [contract.path, [route as SiteRoomRouteName, contract.method] as const] as const,
  ),
  ["stream", ["stream", "GET"] as const],
]);

function siteApiHeaders(): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "tools=(self)",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
}

function siteJsonResponse(body: SiteWireObject, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: siteApiHeaders() });
}

function siteFailure(
  status: number,
  errorCode: string,
  summary: string,
  retryable = false,
): Response {
  return siteJsonResponse(
    {
      ok: false,
      status: "rejected",
      summary,
      error_code: errorCode,
      retryable,
      http_status: status,
    },
    status,
  );
}

function parseSiteRoute(url: URL): ParsedSiteRoute | undefined {
  const match = /^\/api\/site-rooms\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (match === null) return undefined;
  let roomId: string;
  try {
    roomId = decodeURIComponent(match[1] ?? "");
  } catch {
    return undefined;
  }
  const room = SiteRoomIdSchema.safeParse(roomId);
  const route = siteRouteByPath.get(match[2] ?? "");
  if (!room.success || route === undefined) return undefined;
  return { roomId: room.data, route: route[0], method: route[1] };
}

function exactNumberQuery(url: URL, key: string): number | undefined | null {
  const values = url.searchParams.getAll(key);
  if (values.length === 0) return undefined;
  if (values.length !== 1) return null;
  const value = Number(values[0]);
  return Number.isSafeInteger(value) ? value : null;
}

const SITE_PAGE_CONTEXT_QUERY_KEYS = [
  "page_timeline_second",
  "page_visible_layer",
  "page_selection_id",
  "page_selection_kind",
  "page_ground_region_id",
  "page_conflict_id",
] as const;

function readPageContextQuery(
  url: URL,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly response: Response } {
  const present = SITE_PAGE_CONTEXT_QUERY_KEYS.some((key) => url.searchParams.has(key));
  if (!present) return { ok: true, value: {} };
  const timeline = exactNumberQuery(url, "page_timeline_second");
  const layers = url.searchParams.getAll("page_visible_layer");
  const selectionIds = url.searchParams.getAll("page_selection_id");
  const selectionKinds = url.searchParams.getAll("page_selection_kind");
  const groundRegions = url.searchParams.getAll("page_ground_region_id");
  const conflicts = url.searchParams.getAll("page_conflict_id");
  if (
    timeline === null ||
    timeline === undefined ||
    layers.length !== 1 ||
    selectionIds.length > 1 ||
    selectionKinds.length > 1 ||
    selectionIds.length !== selectionKinds.length ||
    groundRegions.length > 1 ||
    conflicts.length > 1
  ) {
    return {
      ok: false,
      response: siteFailure(
        400,
        "invalid_page_context",
        "Page context requires one timeline/layer and an unambiguous selection and focus.",
      ),
    };
  }
  return {
    ok: true,
    value: {
      page_context: {
        timeline_second: timeline,
        visible_layer: layers[0],
        ...(selectionIds.length === 0
          ? {}
          : { selection: { id: selectionIds[0], kind: selectionKinds[0] } }),
        ...(groundRegions.length === 0 ? {} : { selected_ground_region_id: groundRegions[0] }),
        ...(conflicts.length === 0 ? {} : { focused_conflict_id: conflicts[0] }),
      },
    },
  };
}

function readSiteQuery(
  route: SiteRoomRouteName,
  url: URL,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response } {
  let allowed: ReadonlySet<string>;
  if (
    route === "read_site_state" ||
    route === "read_full_site_context" ||
    route === "read_agent_visual_context"
  ) {
    allowed = new Set([
      "known_world_revision",
      "known_plan_revision",
      "include",
      "object_id",
      ...SITE_PAGE_CONTEXT_QUERY_KEYS,
    ]);
  } else if (route === "inspect_movement_graph") {
    allowed = new Set([
      "expected_world_revision",
      "expected_plan_revision",
      "anchor",
      "node_id",
      "max_hops",
      ...SITE_PAGE_CONTEXT_QUERY_KEYS,
    ]);
  } else if (route === "focus_rehearsal_event") {
    allowed = new Set([
      "expected_world_revision",
      "expected_plan_revision",
      "rehearsal_id",
      "event_id",
      ...SITE_PAGE_CONTEXT_QUERY_KEYS,
    ]);
  } else if (route === "read_shift_briefing") {
    allowed = new Set([
      "expected_world_revision",
      "expected_plan_revision",
      "format",
      ...SITE_PAGE_CONTEXT_QUERY_KEYS,
    ]);
  } else {
    allowed = new Set();
  }
  if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) {
    return {
      ok: false,
      response: siteFailure(
        400,
        "invalid_query",
        "The request contains an unsupported query field.",
      ),
    };
  }
  const pageContext = readPageContextQuery(url);
  if (!pageContext.ok) return pageContext;
  if (
    route === "read_site_state" ||
    route === "read_full_site_context" ||
    route === "read_agent_visual_context"
  ) {
    const knownWorld = exactNumberQuery(url, "known_world_revision");
    const knownPlan = exactNumberQuery(url, "known_plan_revision");
    if (knownWorld === null || knownPlan === null) {
      return {
        ok: false,
        response: siteFailure(
          400,
          "invalid_query",
          "Known revisions must be unique safe integers.",
        ),
      };
    }
    return {
      ok: true,
      value: {
        ...(knownWorld === undefined ? {} : { known_world_revision: knownWorld }),
        ...(knownPlan === undefined ? {} : { known_plan_revision: knownPlan }),
        ...(url.searchParams.getAll("include").length === 0
          ? {}
          : { include: url.searchParams.getAll("include") }),
        ...(url.searchParams.getAll("object_id").length === 0
          ? {}
          : { object_ids: url.searchParams.getAll("object_id") }),
        ...pageContext.value,
      },
    };
  }
  if (route === "inspect_movement_graph") {
    const world = exactNumberQuery(url, "expected_world_revision");
    const plan = exactNumberQuery(url, "expected_plan_revision");
    const anchors = url.searchParams.getAll("anchor");
    const nodes = url.searchParams.getAll("node_id");
    const hops = exactNumberQuery(url, "max_hops");
    if (
      world === null ||
      plan === null ||
      world === undefined ||
      plan === undefined ||
      anchors.length !== 1 ||
      nodes.length > 1 ||
      hops === null
    ) {
      return {
        ok: false,
        response: siteFailure(
          400,
          "invalid_query",
          "Graph inspection requires one exact W/P, anchor, and optional node/hop bound.",
        ),
      };
    }
    return {
      ok: true,
      value: {
        expected_world_revision: world,
        expected_plan_revision: plan,
        anchor: anchors[0],
        ...(nodes.length === 0 ? {} : { node_id: nodes[0] }),
        ...(hops === undefined ? {} : { max_hops: hops }),
        ...pageContext.value,
      },
    };
  }
  if (route === "focus_rehearsal_event") {
    const world = exactNumberQuery(url, "expected_world_revision");
    const plan = exactNumberQuery(url, "expected_plan_revision");
    const rehearsals = url.searchParams.getAll("rehearsal_id");
    const events = url.searchParams.getAll("event_id");
    if (
      world === null ||
      plan === null ||
      world === undefined ||
      plan === undefined ||
      rehearsals.length !== 1 ||
      events.length !== 1
    ) {
      return {
        ok: false,
        response: siteFailure(
          400,
          "invalid_query",
          "Focus requires one exact W/P and rehearsal/event identity.",
        ),
      };
    }
    return {
      ok: true,
      value: {
        expected_world_revision: world,
        expected_plan_revision: plan,
        rehearsal_id: rehearsals[0],
        event_id: events[0],
        ...pageContext.value,
      },
    };
  }
  if (route === "read_shift_briefing") {
    const world = exactNumberQuery(url, "expected_world_revision");
    const plan = exactNumberQuery(url, "expected_plan_revision");
    const formats = url.searchParams.getAll("format");
    if (
      world === null ||
      plan === null ||
      world === undefined ||
      plan === undefined ||
      formats.length > 1
    ) {
      return {
        ok: false,
        response: siteFailure(
          400,
          "invalid_query",
          "Briefing requires one exact world and plan revision.",
        ),
      };
    }
    return {
      ok: true,
      value: {
        expected_world_revision: world,
        expected_plan_revision: plan,
        ...(formats.length === 0 ? {} : { format: formats[0] }),
        ...pageContext.value,
      },
    };
  }
  return { ok: true, value: {} };
}

async function readSiteBoundedJson(
  request: Request,
): Promise<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response }
> {
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: siteFailure(
        415,
        "unsupported_media_type",
        "Content-Type must be application/json.",
      ),
    };
  }
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    const parsed = Number(declaredLength);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return {
        ok: false,
        response: siteFailure(
          400,
          "invalid_content_length",
          "Content-Length must be a non-negative integer.",
        ),
      };
    }
    if (parsed > MAX_SITE_REQUEST_BODY_BYTES) {
      return {
        ok: false,
        response: siteFailure(
          413,
          "request_body_too_large",
          "Request body exceeds the 64 KiB limit.",
        ),
      };
    }
  }
  if (request.body === null) {
    return { ok: false, response: siteFailure(400, "malformed_json", "A JSON body is required.") };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_SITE_REQUEST_BODY_BYTES) {
        await reader.cancel("Site-room request exceeded 64 KiB.");
        return {
          ok: false,
          response: siteFailure(
            413,
            "request_body_too_large",
            "Request body exceeds the 64 KiB limit.",
          ),
        };
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return {
      ok: false,
      response: siteFailure(400, "malformed_json", "Request body is not valid JSON."),
    };
  }
}

function siteOriginFailure(request: Request, url: URL, required: boolean): Response | undefined {
  const origin = request.headers.get("Origin");
  if (
    request.headers.get("Sec-Fetch-Site") === "cross-site" ||
    (required && origin === null) ||
    (origin !== null && origin !== url.origin)
  ) {
    return siteFailure(403, "origin_rejected", "Same-origin request required.");
  }
  return undefined;
}

async function rateKey(label: string, value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const fingerprint = [...digest]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  return `${label}:${fingerprint}`;
}

function accessScope(route: ParsedSiteRoute): "agent" | "human" | "stream" {
  if (route.route === "stream") return "stream";
  if (route.route === "read_full_site_context" || route.route.startsWith("human_")) {
    return "human";
  }
  return "agent";
}

export async function siteRoomAccessRateKeys(
  route: ParsedSiteRoute,
  request: Request,
): Promise<readonly [string, string]> {
  const scope = accessScope(route);
  return Promise.all([
    rateKey(`room-${scope}`, route.roomId),
    rateKey(`access-source-${scope}`, clientSource(request)),
  ]);
}

function clientSource(request: Request): string {
  return request.headers.get("CF-Connecting-IP")?.trim() || "cloudflare-source-unavailable";
}

export async function siteRoomProvisionRateKeys(
  request: Request,
  humanCapability: string,
): Promise<readonly [string, string]> {
  return Promise.all([
    rateKey("provision-principal", humanCapability),
    rateKey("provision-source", clientSource(request)),
  ]);
}

function rateLimited(errorCode: string, summary: string): Response {
  const response = siteFailure(429, errorCode, summary, true);
  response.headers.set("Retry-After", "60");
  return response;
}

function provisioningUnavailable(): Response {
  return siteFailure(
    503,
    "room_provisioning_unavailable",
    "New workspace creation is not configured on this deployment.",
    true,
  );
}

async function verifyProvisioningChallenge(
  request: Request,
  env: ShiftscapeEnv,
  token: string | undefined,
): Promise<Response | undefined> {
  if (env.SHIFTSCAPE_PROVISIONING_MODE === "development") {
    return token === undefined || token === DEVELOPMENT_PROVISIONING_TOKEN
      ? undefined
      : siteFailure(
          403,
          "room_provisioning_rejected",
          "The local workspace provisioning token was rejected.",
        );
  }
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY) return provisioningUnavailable();
  if (token === undefined) {
    return siteFailure(
      403,
      "room_provisioning_challenge_required",
      "Complete the workspace security check before creating this room.",
      true,
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("turnstile_timeout"), 5_000);
  let response: Response;
  try {
    response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET_KEY,
        response: token,
        ...(request.headers.get("CF-Connecting-IP")?.trim()
          ? { remoteip: request.headers.get("CF-Connecting-IP")?.trim() }
          : {}),
        idempotency_key: crypto.randomUUID(),
      }),
      signal: controller.signal,
    });
  } catch {
    return siteFailure(
      503,
      "room_provisioning_verification_unavailable",
      "The workspace security check could not be verified. Retry shortly.",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    return siteFailure(
      503,
      "room_provisioning_verification_unavailable",
      "The workspace security check could not be verified. Retry shortly.",
      true,
    );
  }
  let verification: TurnstileVerification;
  try {
    verification = (await response.json()) as TurnstileVerification;
  } catch {
    return siteFailure(
      503,
      "room_provisioning_verification_unavailable",
      "The workspace security check returned an invalid response. Retry shortly.",
      true,
    );
  }
  if (
    verification.success !== true ||
    verification.action !== PROVISIONING_ACTION ||
    verification.hostname !== new URL(request.url).hostname
  ) {
    return siteFailure(
      403,
      "room_provisioning_rejected",
      "The workspace security check was rejected or expired. Complete it again.",
      true,
    );
  }
  return undefined;
}

function provisioningConfiguration(env: ShiftscapeEnv): Response {
  if (env.SHIFTSCAPE_PROVISIONING_MODE === "development") {
    return siteJsonResponse({
      ok: true,
      provider: "development",
      action: PROVISIONING_ACTION,
    });
  }
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY || !roomHandleProvisioningReady(env)) {
    return provisioningUnavailable();
  }
  return siteJsonResponse({
    ok: true,
    provider: "turnstile",
    site_key: env.TURNSTILE_SITE_KEY,
    action: PROVISIONING_ACTION,
  });
}

async function provisionSiteRoom(
  request: Request,
  env: ShiftscapeEnv,
  url: URL,
): Promise<Response> {
  const originFailure = siteOriginFailure(request, url, true);
  if (originFailure !== undefined) return originFailure;
  const humanCapability = request.headers.get(HUMAN_SITE_CAPABILITY_HEADER);
  const capability = SiteHumanCapabilitySchema.safeParse(humanCapability);
  if (!capability.success) {
    return siteFailure(
      403,
      "human_capability_invalid",
      "A valid superintendent capability is required to create a workspace.",
    );
  }
  const parsed = await readSiteBoundedJson(request);
  if (!parsed.ok) return parsed.response;
  const body = ProvisionSiteRoomBodySchema.safeParse(parsed.value);
  if (!body.success) {
    return siteFailure(
      400,
      "validation_failed",
      "The workspace provisioning request contains invalid fields.",
    );
  }
  const provisionKeys = await siteRoomProvisionRateKeys(request, capability.data);
  const provisionResults = await Promise.all(
    provisionKeys.map((key) => env.ROOM_PROVISION_LIMITER.limit({ key })),
  );
  if (provisionResults.some((result) => !result.success)) {
    return rateLimited(
      "room_provisioning_rate_limited",
      "New workspace creation is temporarily rate limited. Retry in one minute.",
    );
  }
  const challengeFailure = await verifyProvisioningChallenge(
    request,
    env,
    body.data.provisioning_token,
  );
  if (challengeFailure !== undefined) return challengeFailure;
  const roomId = await createSiteRoomHandle(env, capability.data);
  if (!roomId) return provisioningUnavailable();
  return siteJsonResponse({
    ok: true,
    status: "room_handle_issued",
    summary: "A verified Riverside workspace is ready to initialize.",
    room_id: roomId,
  });
}

async function invokeSiteRoom(
  request: Request,
  env: ShiftscapeEnv,
  url: URL,
  route: ParsedSiteRoute,
): Promise<Response> {
  if (request.method !== route.method) {
    const response = siteFailure(
      405,
      "method_not_allowed",
      `${route.method} is required for this route.`,
    );
    response.headers.set("Allow", route.method);
    return response;
  }
  const originFailure = siteOriginFailure(
    request,
    url,
    request.method !== "GET" || route.route === "stream",
  );
  if (originFailure !== undefined) return originFailure;
  const handle = await verifySiteRoomHandle(env, route.roomId);
  if (handle === "unavailable") return provisioningUnavailable();
  if (handle === "invalid") {
    return siteFailure(404, "room_not_found", "The requested site room does not exist.");
  }
  const accessKeys = await siteRoomAccessRateKeys(route, request);
  const roomAccess = await env.ROOM_ACCESS_LIMITER.limit({ key: accessKeys[0] });
  if (!roomAccess.success) {
    return rateLimited(
      "room_access_rate_limited",
      "Site-room access is temporarily rate limited. Retry in one minute.",
    );
  }
  const sourceAccess = await env.ROOM_ACCESS_LIMITER.limit({ key: accessKeys[1] });
  if (!sourceAccess.success) {
    return rateLimited(
      "room_access_rate_limited",
      "Site-room access is temporarily rate limited. Retry in one minute.",
    );
  }
  if (route.route === "stream") {
    const room = env.SITE_ROOMS.getByName(route.roomId);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return siteFailure(426, "websocket_upgrade_required", "Upgrade: websocket is required.");
    }
    const credential = streamCredential(request);
    if (credential.role === "invalid") {
      return siteFailure(
        400,
        "stream_protocol_invalid",
        "The realtime stream protocol is invalid.",
      );
    }
    if (
      credential.role === "human" &&
      !(await verifySiteRoomClaimBinding(env, route.roomId, credential.capability))
    ) {
      return siteFailure(
        403,
        "human_capability_invalid",
        "This realtime stream is not bound to the workspace superintendent.",
      );
    }
    const headers = new Headers(request.headers);
    headers.set(SITE_STREAM_ROLE_HEADER, credential.role);
    return room.fetch(new Request(request, { headers }));
  }
  let body: unknown;
  if (request.method === "GET") {
    const query = readSiteQuery(route.route, url);
    if (!query.ok) return query.response;
    body = query.value;
  } else {
    const parsed = await readSiteBoundedJson(request);
    if (!parsed.ok) return parsed.response;
    body = parsed.value;
  }
  if (route.route === "human_claim") {
    const humanCapability = request.headers.get(HUMAN_SITE_CAPABILITY_HEADER);
    const capability = SiteHumanCapabilitySchema.safeParse(humanCapability);
    if (!capability.success) {
      return siteFailure(
        403,
        "human_capability_invalid",
        "A valid superintendent capability is required.",
      );
    }
    const claimBody = HumanClaimBodySchema.safeParse(body);
    if (!claimBody.success) {
      return siteFailure(
        400,
        "validation_failed",
        "The workspace claim request contains invalid fields.",
      );
    }
    if (!(await verifySiteRoomClaimBinding(env, route.roomId, capability.data))) {
      return siteFailure(
        403,
        "human_capability_invalid",
        "This workspace handle is bound to a different superintendent capability.",
      );
    }
  }
  const room = env.SITE_ROOMS.getByName(route.roomId);
  const result: SiteRoomRpcResponse = await room.invoke({
    roomId: route.roomId,
    route: route.route,
    body,
    ...(request.headers.get(HUMAN_SITE_CAPABILITY_HEADER) === null
      ? {}
      : { humanCapability: request.headers.get(HUMAN_SITE_CAPABILITY_HEADER) as string }),
  });
  return siteJsonResponse(result.body, result.status);
}

function methodNotAllowed(method: "GET" | "POST"): Response {
  const response = siteJsonResponse(
    {
      ok: false,
      status: "rejected",
      summary: `${method} is required for this route.`,
      error_code: "method_not_allowed",
      retryable: false,
      allowed_method: method,
    },
    405,
  );
  response.headers.set("Allow", method);
  return response;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return siteJsonResponse({ status: "ok", service: "shiftscape" });
    }

    if (url.pathname === "/api/provisioning") {
      if (request.method === "GET") return provisioningConfiguration(env);
      if (request.method === "POST") {
        try {
          return await provisionSiteRoom(request, env, url);
        } catch (error) {
          console.error(
            JSON.stringify({
              message: "Site-room provisioning failed",
              error: error instanceof Error ? error.message : "Unknown provisioning error",
            }),
          );
          return siteFailure(500, "internal_error", "The site room could not be provisioned.");
        }
      }
      const response = methodNotAllowed("GET");
      response.headers.set("Allow", "GET, POST");
      return response;
    }

    if (url.pathname.startsWith("/api/site-rooms/")) {
      const siteRoute = parseSiteRoute(url);
      if (siteRoute === undefined) {
        return siteFailure(404, "not_found", "The requested site-room route does not exist.");
      }
      try {
        return await invokeSiteRoom(request, env, url, siteRoute);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "Site-room request failed",
            route: siteRoute.route,
            method: request.method,
            error: error instanceof Error ? error.message : "Unknown site-room error",
          }),
        );
        return siteFailure(500, "internal_error", "The site room could not complete the request.");
      }
    }

    return siteFailure(404, "not_found", "The requested route does not exist.");
  },
} satisfies ExportedHandler<ShiftscapeEnv>;
