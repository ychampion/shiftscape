export const SITE_ROOM_HTTP_ROUTES = {
  read_site_state: { method: "GET", path: "context" },
  read_full_site_context: { method: "GET", path: "context/full" },
  create_pour_proposal: { method: "POST", path: "proposals/create" },
  revise_pour_proposal: { method: "POST", path: "proposals/revise" },
  run_pour_rehearsal: { method: "POST", path: "rehearsals/run" },
  focus_rehearsal_event: { method: "GET", path: "rehearsals/events/focus" },
  request_plan_review: { method: "POST", path: "reviews/request" },
  read_shift_briefing: { method: "GET", path: "briefing" },
  undo_agent_change: { method: "POST", path: "proposals/undo" },
  human_locked_world_event: { method: "POST", path: "human/world-events" },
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
