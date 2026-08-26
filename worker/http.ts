import { RoomIdSchema } from "./room-schemas.js";
import type { JsonObject } from "./json.js";
import type { RoomRouteName } from "./contracts.js";

const MAX_REQUEST_BODY_BYTES = 64 * 1024;

interface ParsedRoomRoute {
  readonly roomId: string;
  readonly route: RoomRouteName | "stream";
  readonly method: "GET" | "POST";
}

const ROUTES = new Map<string, readonly [RoomRouteName | "stream", "GET" | "POST"]>([
  ["context", ["read_context", "GET"]],
  ["plan/propose", ["propose_plan", "POST"]],
  ["plan/revise", ["revise_plan", "POST"]],
  ["conflicts/inspect", ["inspect_conflicts", "POST"]],
  ["simulations/run", ["run_simulation", "POST"]],
  ["assumptions/evidence", ["attach_evidence", "POST"]],
  ["plan/undo", ["undo_plan", "POST"]],
  ["approval-requests/request", ["request_approval", "POST"]],
  ["briefing/read", ["read_briefing", "POST"]],
  ["human/plan/replace", ["human_replace_plan", "POST"]],
  ["human/plan/undo", ["human_undo_plan", "POST"]],
  ["human/assumptions/verify", ["human_verify_assumption", "POST"]],
  ["human/checkpoints/complete", ["human_complete_checkpoint", "POST"]],
  ["human/approvals/grant", ["human_grant_approval", "POST"]],
  ["demo/dock-3/close", ["demo_close_dock_3", "POST"]],
  ["human/reset", ["human_reset", "POST"]],
  ["stream", ["stream", "GET"]],
]);

export function parseRoomRoute(
  url: URL,
):
  | { readonly ok: true; readonly value: ParsedRoomRoute }
  | { readonly ok: false; readonly status: 404; readonly error: JsonObject } {
  const match = /^\/api\/rooms\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!match) {
    return { ok: false, status: 404, error: { ok: false, error: { code: "not_found" } } };
  }

  let roomId: string;
  try {
    roomId = decodeURIComponent(match[1] ?? "");
  } catch {
    return {
      ok: false,
      status: 404,
      error: { ok: false, error: { code: "not_found" } },
    };
  }

  const room = RoomIdSchema.safeParse(roomId);
  const route = ROUTES.get(match[2] ?? "");
  if (!room.success || !route) {
    return {
      ok: false,
      status: 404,
      error: { ok: false, error: { code: "not_found" } },
    };
  }

  return {
    ok: true,
    value: { roomId: room.data, route: route[0], method: route[1] },
  };
}

export function apiHeaders(): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
}

export function jsonResponse(body: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: apiHeaders() });
}

export function enforceSameOrigin(
  request: Request,
  url: URL,
  originRequired: boolean,
): Response | null {
  const origin = request.headers.get("Origin");
  if ((originRequired && origin === null) || (origin !== null && origin !== url.origin)) {
    return jsonResponse(
      { ok: false, error: { code: "origin_rejected", message: "Same-origin request required." } },
      403,
    );
  }
  return null;
}

export async function readBoundedJson(
  request: Request,
): Promise<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response }
> {
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: jsonResponse(
        {
          ok: false,
          error: {
            code: "unsupported_media_type",
            message: "Content-Type must be application/json.",
          },
        },
        415,
      ),
    };
  }

  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return {
        ok: false,
        response: jsonResponse({ ok: false, error: { code: "invalid_content_length" } }, 400),
      };
    }
    if (parsedLength > MAX_REQUEST_BODY_BYTES) {
      return {
        ok: false,
        response: jsonResponse(
          { ok: false, error: { code: "request_body_too_large", maximum_bytes: 65_536 } },
          413,
        ),
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: { code: "malformed_json" } }, 400),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteLength += next.value.byteLength;
      if (byteLength > MAX_REQUEST_BODY_BYTES) {
        await reader.cancel("Request body exceeded 64 KiB.");
        return {
          ok: false,
          response: jsonResponse(
            { ok: false, error: { code: "request_body_too_large", maximum_bytes: 65_536 } },
            413,
          ),
        };
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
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
      response: jsonResponse({ ok: false, error: { code: "malformed_json" } }, 400),
    };
  }
}

export function readContextQuery(
  url: URL,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response } {
  const allowed = new Set(["known_world_revision", "include"]);
  if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: { code: "invalid_query" } }, 400),
    };
  }

  const knownValues = url.searchParams.getAll("known_world_revision");
  if (knownValues.length > 1) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: { code: "invalid_query" } }, 400),
    };
  }

  const known = knownValues[0];
  const knownWorldRevision = known === undefined ? undefined : Number(known);
  const include = url.searchParams.getAll("include");

  return {
    ok: true,
    value: {
      ...(knownWorldRevision === undefined ? {} : { known_world_revision: knownWorldRevision }),
      ...(include.length === 0 ? {} : { include }),
    },
  };
}
