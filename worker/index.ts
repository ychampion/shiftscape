import {
  enforceSameOrigin,
  jsonResponse,
  parseRoomRoute,
  readBoundedJson,
  readContextQuery,
} from "./http.js";
import { ShiftRoom } from "./shift-room.js";

export { ShiftRoom };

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
      return jsonResponse({ status: "ok", service: "shiftscape" });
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
