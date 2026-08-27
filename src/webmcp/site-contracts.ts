export type SiteJsonPrimitive = boolean | number | string | null;

export type SiteJsonValue =
  SiteJsonPrimitive | readonly SiteJsonValue[] | { readonly [key: string]: SiteJsonValue };

/**
 * Compact result returned to the browser agent. Implementations should keep the
 * serialised value within SITE_TOOL_OUTPUT_BUDGET_CHARS.
 */
export interface SiteToolResult {
  readonly ok: boolean;
  readonly status: string;
  readonly summary: string;
  readonly [key: string]: SiteJsonValue;
}

export const SITE_TOOL_OUTPUT_BUDGET_CHARS = 1_500;

export interface SiteToolRequestOptions {
  readonly signal: AbortSignal;
}

export type SitePageLayer = "live" | "baseline" | "proposal" | "compare";

export interface SitePageContext {
  readonly selection?: {
    readonly id: string;
    readonly kind: string;
  };
  readonly selected_ground_region_id?: string;
  readonly focused_conflict_id?: string;
  readonly timeline_second: number;
  readonly visible_layer: SitePageLayer;
}

export interface PageContextCarrier {
  /** Injected by Shiftscape after WebMCP validates the model-authored arguments. */
  readonly page_context?: SitePageContext;
}

export interface ExactSiteRevisionInput extends PageContextCarrier {
  readonly expected_world_revision: number;
  readonly expected_plan_revision: number;
}

export interface SiteMutationInput extends ExactSiteRevisionInput {
  readonly operation_id: string;
}

export interface ReadSiteStateInput extends PageContextCarrier {
  readonly known_world_revision?: number;
  readonly known_plan_revision?: number;
  /** Up to 12 exact server-owned object IDs for a bounded geometry projection. */
  readonly object_ids?: readonly string[];
  readonly include?: readonly (
    "activity" | "constraints" | "plan" | "proposal" | "rehearsals" | "routes" | "world"
  )[];
}

export interface PourMovementInput {
  /** Existing truck identifier read from the live site context. */
  readonly truck_id: string;
  /** Ordered directed edges read from inspect_movement_graph. Geometry is compiled server-side. */
  readonly edge_ids: readonly string[];
  readonly scheduled_arrival_second: number;
}

export interface ProposalUncertaintyInput {
  readonly target_id: string;
  readonly summary: string;
  readonly confidence: "low" | "medium" | "high";
}

export interface CreatePourProposalInput extends SiteMutationInput {
  readonly title: string;
  readonly reason: string;
  readonly movements: readonly PourMovementInput[];
  readonly rationale: readonly string[];
  readonly uncertainties: readonly ProposalUncertaintyInput[];
}

export type PourPlanChangeInput =
  | {
      readonly kind: "schedule_truck";
      readonly movement: PourMovementInput;
    }
  | {
      readonly kind: "reschedule_truck";
      readonly truck_id: string;
      readonly scheduled_arrival_second: number;
    }
  | {
      readonly kind: "reroute_truck";
      readonly truck_id: string;
      readonly edge_ids: readonly string[];
    }
  | {
      readonly kind: "remove_truck";
      readonly truck_id: string;
    };

export interface RevisePourProposalInput extends SiteMutationInput {
  readonly proposal_id: string;
  readonly expected_proposal_revision: number;
  readonly reason: string;
  readonly changes: readonly PourPlanChangeInput[];
}

export interface FocusRehearsalEventInput extends ExactSiteRevisionInput {
  readonly rehearsal_id: string;
  readonly event_id: string;
}

export interface RunPourRehearsalInput extends SiteMutationInput {
  readonly target: "baseline" | "candidate";
  readonly proposal_id?: string;
  readonly expected_proposal_revision?: number;
}

export interface InspectMovementGraphInput extends ExactSiteRevisionInput {
  readonly anchor:
    "entry_gates" | "service" | "current_selection" | "selected_ground_region" | "focused_conflict";
  readonly node_id?: string;
  readonly max_hops?: number;
}

export interface AskFieldQuestionInput extends SiteMutationInput {
  readonly question_kind: "ground_condition" | "gate_availability";
  readonly target_ref: "current_selection" | "selected_ground_region" | "focused_conflict";
  readonly question: string;
}

export interface RunRobustnessRehearsalInput extends SiteMutationInput {
  readonly proposal_id: string;
  readonly expected_proposal_revision: number;
  readonly profile: "operational-v1";
}

export interface RequestPlanReviewInput extends SiteMutationInput {
  readonly proposal_id: string;
  readonly expected_proposal_revision: number;
  readonly rehearsal_id: string;
  readonly note?: string;
}

export interface ReadShiftBriefingInput extends ExactSiteRevisionInput {
  readonly format?: "structured" | "text";
}

export interface UndoAgentChangeInput extends SiteMutationInput {
  readonly proposal_id: string;
  readonly target_change_id: string;
  readonly reason: string;
}

/**
 * Authoritative application boundary injected into the WebMCP transport. Route
 * geometry, constraints, simulation, revision checks, review, and undo policy
 * remain server-owned behind this interface.
 */
export interface SiteToolApi {
  readSiteState(
    input: ReadSiteStateInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  inspectMovementGraph(
    input: InspectMovementGraphInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  createPourProposal(
    input: CreatePourProposalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  revisePourProposal(
    input: RevisePourProposalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  focusRehearsalEvent(
    input: FocusRehearsalEventInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  runPourRehearsal(
    input: RunPourRehearsalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  runRobustnessRehearsal(
    input: RunRobustnessRehearsalInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  askFieldQuestion(
    input: AskFieldQuestionInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  requestPlanReview(
    input: RequestPlanReviewInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  readShiftBriefing(
    input: ReadShiftBriefingInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
  undoAgentChange(
    input: UndoAgentChangeInput,
    options: SiteToolRequestOptions,
  ): Promise<SiteToolResult>;
}

export type SiteToolSurface =
  | "activity"
  | "briefing"
  | "conflicts"
  | "field"
  | "graph"
  | "history"
  | "proposal"
  | "rehearsal"
  | "review"
  | "site";

export interface SiteToolFocus {
  readonly surface: SiteToolSurface;
  readonly target_id?: string;
  readonly point_mm?: {
    readonly x: number;
    readonly z: number;
  };
}

export interface SiteToolUiEffect {
  readonly activity_id: string;
  readonly tool_name: string;
  readonly phase: "started" | "settled";
  readonly outcome: "error" | "rejected" | "running" | "stale" | "success";
  readonly summary: string;
  readonly focus: SiteToolFocus;
}

/**
 * The product owns this bridge. Resolving presentToolActivity means the shared
 * page has visibly committed the activity/focus effect, not merely queued it.
 */
export interface SiteToolUiBridge {
  readPageContext(): SitePageContext;
  presentToolActivity(effect: SiteToolUiEffect, options: SiteToolRequestOptions): Promise<void>;
}
