import {
  enforceSameOrigin,
  jsonResponse,
  parseRoomRoute,
  readBoundedJson,
  readContextQuery,
} from "./http.js";
import type { SiteJsonValue } from "../src/webmcp/site-contracts.js";
import { ShiftRoom } from "./shift-room.js";
import {
  SITE_ROOM_HTTP_ROUTES,
  type SiteRoomHttpMethod,
  type SiteRoomRouteName,
} from "./site-contracts.js";
import { SiteRoom, type SiteRoomRpcResponse } from "./site-room.js";
import { SiteRoomIdSchema } from "./site-room-schemas.js";

export { ShiftRoom, SiteRoom };

const MAX_SITE_REQUEST_BODY_BYTES = 64 * 1024;

type SiteWireObject = { readonly [key: string]: SiteJsonValue };

interface ParsedSiteRoute {
  readonly roomId: string;
  readonly route: SiteRoomRouteName | "stream";
  readonly method: SiteRoomHttpMethod | "GET";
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

function siteFailure(status: number, errorCode: string, summary: string): Response {
  return siteJsonResponse(
    {
      ok: false,
      status: "rejected",
      summary,
      error_code: errorCode,
      retryable: false,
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

function readSiteQuery(
  route: SiteRoomRouteName,
  url: URL,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response } {
  let allowed: ReadonlySet<string>;
  if (route === "read_site_state" || route === "read_full_site_context") {
    allowed = new Set(["known_world_revision", "known_plan_revision", "include", "object_id"]);
  } else if (route === "focus_rehearsal_event") {
    allowed = new Set([
      "expected_world_revision",
      "expected_plan_revision",
      "rehearsal_id",
      "event_id",
    ]);
  } else if (route === "read_shift_briefing") {
    allowed = new Set(["expected_world_revision", "expected_plan_revision", "format"]);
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
  if (route === "read_site_state" || route === "read_full_site_context") {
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

async function invokeSiteRoom(
  request: Request,
  env: Env,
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
  const room = env.SITE_ROOMS.getByName(route.roomId);
  if (route.route === "stream") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return siteFailure(426, "websocket_upgrade_required", "Upgrade: websocket is required.");
    }
    return room.fetch(request);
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
  const result: SiteRoomRpcResponse = await room.invoke({
    roomId: route.roomId,
    route: route.route,
    body,
  });
  return siteJsonResponse(result.body, result.status);
}

function methodNotAllowed(method: "GET" | "POST"): Response {
  const response = jsonResponse(
    {
      ok: false,
      error: { code: "method_not_allowed", allowed_method: method },
    },
    405,
  );
  response.headers.set("Allow", method);
  return response;
}

function requestOriginRequired(request: Request, route: "stream" | string): boolean {
  return request.method !== "GET" || route === "stream";
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return siteJsonResponse({ status: "ok", service: "shiftscape" });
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
            path: url.pathname,
            error: error instanceof Error ? error.message : "Unknown site-room error",
          }),
        );
        return siteFailure(500, "internal_error", "The site room could not complete the request.");
      }
    }

    const parsedRoute = parseRoomRoute(url);
    if (!parsedRoute.ok) return jsonResponse(parsedRoute.error, parsedRoute.status);
    const { roomId, route, method } = parsedRoute.value;
    if (request.method !== method) return methodNotAllowed(method);

    const originFailure = enforceSameOrigin(request, url, requestOriginRequired(request, route));
    if (originFailure) return originFailure;

    if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
      return jsonResponse(
        { ok: false, error: { code: "origin_rejected", message: "Cross-site request rejected." } },
        403,
      );
    }

    const room = env.SHIFT_ROOMS.getByName(roomId);
    if (route === "stream") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return jsonResponse({ ok: false, error: { code: "websocket_upgrade_required" } }, 426);
      }
      return room.fetch(request);
    }

    let body: unknown;
    if (method === "GET") {
      const parsedQuery = readContextQuery(url);
      if (!parsedQuery.ok) return parsedQuery.response;
      body = parsedQuery.value;
    } else {
      const parsedBody = await readBoundedJson(request);
      if (!parsedBody.ok) return parsedBody.response;
      body = parsedBody.value;
    }

    try {
      const result = await room.invoke({ roomId, route, body });
      return jsonResponse(result.body, result.status);
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "Room request failed",
          path: url.pathname,
          error: error instanceof Error ? error.message : "Unknown room error",
        }),
      );
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "internal_error",
            message: "The shift room could not complete the request.",
          },
        },
        500,
      );
    }
  },
} satisfies ExportedHandler<Env>;
