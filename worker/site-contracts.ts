export const SITE_STREAM_ROLE_HEADER = "X-Shiftscape-Internal-Stream-Role";
export type SiteStreamRole = "agent" | "human";

export const SITE_ROOM_HTTP_ROUTES = {
  read_site_state: { method: "GET", path: "context" },
  read_full_site_context: { method: "GET", path: "context/full" },
  read_agent_visual_context: { method: "GET", path: "context/visual" },
  inspect_movement_graph: { method: "GET", path: "movement-graph" },
  create_pour_proposal: { method: "POST", path: "proposals/create" },
  revise_pour_proposal: { method: "POST", path: "proposals/revise" },
  run_pour_rehearsal: { method: "POST", path: "rehearsals/run" },
  run_robustness_rehearsal: { method: "POST", path: "rehearsals/robustness" },
  focus_rehearsal_event: { method: "GET", path: "rehearsals/events/focus" },
  ask_field_question: { method: "POST", path: "field-questions" },
  request_plan_review: { method: "POST", path: "reviews/request" },
  read_shift_briefing: { method: "GET", path: "briefing" },
  undo_agent_change: { method: "POST", path: "proposals/undo" },
  human_locked_world_event: { method: "POST", path: "human/world-events" },
  human_answer_field_question: { method: "POST", path: "human/field-questions/answer" },
  human_approve_plan: { method: "POST", path: "human/approvals" },
  human_exact_undo: { method: "POST", path: "human/undo" },
  human_claim: { method: "POST", path: "human/claim" },
} as const;

export type SiteRoomRouteName = keyof typeof SITE_ROOM_HTTP_ROUTES;
export type SiteRoomHttpMethod = (typeof SITE_ROOM_HTTP_ROUTES)[SiteRoomRouteName]["method"];

export interface SiteRoomInvocation {
  readonly roomId: string;
  readonly route: SiteRoomRouteName;
  readonly body: unknown;
  readonly humanCapability?: string;
}
