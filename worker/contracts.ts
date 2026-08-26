import type { JsonObject } from "./json.js";

export const ROOM_ROUTE_NAMES = [
  "read_context",
  "propose_plan",
  "revise_plan",
  "inspect_conflicts",
  "run_simulation",
  "attach_evidence",
  "undo_plan",
  "request_approval",
  "read_briefing",
  "human_replace_plan",
  "human_undo_plan",
  "human_verify_assumption",
  "human_complete_checkpoint",
  "human_grant_approval",
  "demo_close_dock_3",
  "human_reset",
] as const;

export type RoomRouteName = (typeof ROOM_ROUTE_NAMES)[number];

export interface RoomInvocation {
  readonly roomId: string;
  readonly route: RoomRouteName;
  readonly body: unknown;
}

export interface RoomRpcResponse {
  readonly status: number;
  readonly body: JsonObject;
}

export interface ApiError {
  readonly code: string;
  readonly [key: string]: unknown;
}
