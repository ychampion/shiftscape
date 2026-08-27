import type {
  PlanApproval,
  PlanRevisionRecord,
  ProposalRecord,
  RehearsalArtifact,
  RobustnessArtifact,
  FieldQuestion,
  ReversibleRoomChange,
  ReviewRequest,
  RoomActivity,
  RoomContext,
  ShiftBriefing,
  SiteRoomState,
  WorldRevisionRecord,
} from "../room/contracts.js";
import type { ProposalFreshness } from "../spatial/contracts.js";
import type { SiteJsonValue, SiteToolResult } from "../webmcp/site-contracts.js";

export type SnakeCaseKey<TValue extends string> = TValue extends `${infer Head}${infer Tail}`
  ? Head extends Lowercase<Head>
    ? `${Head}${SnakeCaseKey<Tail>}`
    : `_${Lowercase<Head>}${SnakeCaseKey<Tail>}`
  : TValue;

export type SnakeCaseDeep<TValue> = TValue extends SiteJsonValue
  ? TValue extends readonly (infer TItem)[]
    ? readonly SnakeCaseDeep<TItem>[]
    : TValue extends object
      ? {
          readonly [
            TKey in keyof TValue as TKey extends string ? SnakeCaseKey<TKey> : TKey
          ]: SnakeCaseDeep<TValue[TKey]>;
        }
      : TValue
  : TValue extends readonly (infer TItem)[]
    ? readonly SnakeCaseDeep<TItem>[]
    : TValue extends object
      ? {
          readonly [
            TKey in keyof TValue as TKey extends string ? SnakeCaseKey<TKey> : TKey
          ]: SnakeCaseDeep<TValue[TKey]>;
        }
      : TValue;

export type SiteWorldRevisionContract = SnakeCaseDeep<WorldRevisionRecord>;
export type SitePlanRevisionContract = SnakeCaseDeep<PlanRevisionRecord>;
export type SiteProposalContract = SnakeCaseDeep<ProposalRecord>;
export type SiteProposalFreshnessContract = SnakeCaseDeep<ProposalFreshness>;
export type SiteRehearsalContract = SnakeCaseDeep<RehearsalArtifact>;
export type SiteRobustnessContract = SnakeCaseDeep<RobustnessArtifact>;
export type SiteFieldQuestionContract = SnakeCaseDeep<FieldQuestion>;
export type SiteApprovalContract = SnakeCaseDeep<PlanApproval>;
export type SiteReviewRequestContract = SnakeCaseDeep<ReviewRequest>;
export type SiteReversibleChangeContract = SnakeCaseDeep<ReversibleRoomChange>;
export type SiteBriefingContract = SnakeCaseDeep<ShiftBriefing>;
export type SiteActivityContract = SnakeCaseDeep<RoomActivity>;

export interface SiteContextHead {
  readonly site_digest: string;
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly plan_world_revision: number;
  readonly proposal_revision?: number;
  readonly proposal_fresh: boolean;
  readonly approved: boolean;
}

export interface SiteFullContext extends SiteContextHead {
  readonly world: SiteWorldRevisionContract;
  readonly plan: SitePlanRevisionContract;
  readonly active_proposal?: SiteProposalContract;
  readonly proposal_freshness?: SiteProposalFreshnessContract;
  readonly latest_rehearsal?: SiteRehearsalContract;
  readonly baseline_plan?: SitePlanRevisionContract;
  readonly baseline_rehearsal?: SiteRehearsalContract;
  readonly candidate_rehearsal?: SiteRehearsalContract;
  readonly current_robustness?: SiteRobustnessContract;
  readonly field_questions: readonly SiteFieldQuestionContract[];
  readonly pending_field_question?: SiteFieldQuestionContract;
  readonly current_review_request?: SiteReviewRequestContract;
  readonly current_approval?: SiteApprovalContract;
  readonly latest_reversible_change?: SiteReversibleChangeContract;
  readonly latest_briefing?: SiteBriefingContract;
  readonly locked_constraint_count: number;
  readonly activity: readonly SiteActivityContract[];
}

export interface SiteApiFailure extends SiteToolResult {
  readonly ok: false;
  readonly status: "error" | "rejected" | "stale";
  readonly error_code: string;
  readonly retryable: boolean;
  readonly http_status?: number;
}

export interface SiteApiSuccess extends SiteToolResult {
  readonly ok: true;
  readonly world_revision: number;
  readonly plan_revision: number;
}

export interface SiteFullContextSuccess {
  readonly ok: true;
  readonly context: SiteFullContext;
}

export type SiteFullContextResponse = SiteFullContextSuccess | SiteApiFailure;

export interface SiteApiClientOptions {
  readonly roomId: string;
  readonly basePath?: string;
  readonly humanCapability?: string;
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly webSocket?: (url: string, protocols?: string | readonly string[]) => WebSocket;
}

export const HUMAN_SITE_CAPABILITY_HEADER = "X-Shiftscape-Human-Capability";
export const HUMAN_SITE_STREAM_PROTOCOL_PREFIX = "shiftscape-human.";

export interface SiteRoomChangedMessage {
  readonly type: "room_changed";
  readonly world_revision: number;
  readonly plan_revision: number;
  readonly operation_id: string;
}

export interface SiteStreamOptions {
  readonly signal: AbortSignal;
  readonly onError?: (failure: SiteApiFailure) => void;
}

export interface HumanSiteMutationInput {
  readonly operation_id: string;
  readonly expected_world_revision: number;
  readonly expected_plan_revision: number;
}

export type HumanSiteWorldEdit =
  | {
      readonly kind: "set_gate_state";
      readonly gate_id: string;
      readonly state: "open" | "closed";
      readonly reason: string;
    }
  | {
      readonly kind: "keep_sidewalk_open";
      readonly zone_id: string;
      readonly reason: string;
    }
  | {
      readonly kind: "move_barrier";
      readonly barrier_id: string;
      readonly path: {
        readonly points: readonly { readonly x: number; readonly z: number }[];
      };
      readonly reason: string;
    }
  | {
      readonly kind: "add_no_truck_note";
      readonly text: string;
      readonly position_mm: { readonly x: number; readonly z: number };
      readonly area: {
        readonly points: readonly { readonly x: number; readonly z: number }[];
      };
      readonly reason: string;
    };

export interface ApplyHumanWorldEventInput extends HumanSiteMutationInput {
  readonly edit: HumanSiteWorldEdit;
}

export interface HumanApprovePlanInput extends HumanSiteMutationInput {
  readonly request_id: string;
  readonly note?: string;
}

export interface HumanExactUndoInput extends HumanSiteMutationInput {
  readonly target_activity_id: string;
  readonly reason: string;
}

export type HumanFieldQuestionAnswer =
  | {
      readonly kind: "ground_condition";
      readonly condition:
        "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";
      readonly vehicle_access: "open" | "closed";
      readonly note: string;
    }
  | {
      readonly kind: "gate_availability";
      readonly state: "open" | "closed";
      readonly note: string;
    };

export interface HumanAnswerFieldQuestionInput extends HumanSiteMutationInput {
  readonly question_id: string;
  readonly answer: HumanFieldQuestionAnswer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function isPositiveRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isSiteToolResult(value: unknown): value is SiteToolResult {
  return (
    isRecord(value) &&
    typeof value.ok === "boolean" &&
    typeof value.status === "string" &&
    typeof value.summary === "string"
  );
}

export function isSiteApiFailure(value: unknown): value is SiteApiFailure {
  return (
    isSiteToolResult(value) &&
    value.ok === false &&
    typeof value.error_code === "string" &&
    typeof value.retryable === "boolean"
  );
}

export function isSiteApiSuccess(value: unknown): value is SiteApiSuccess {
  return (
    isSiteToolResult(value) &&
    value.ok === true &&
    isPositiveRevision(value.world_revision) &&
    isPositiveRevision(value.plan_revision)
  );
}

export function isSiteContextHead(value: unknown): value is SiteContextHead {
  return (
    isRecord(value) &&
    typeof value.site_digest === "string" &&
    isPositiveRevision(value.world_revision) &&
    isPositiveRevision(value.plan_revision) &&
    isPositiveRevision(value.plan_world_revision) &&
    typeof value.proposal_fresh === "boolean" &&
    typeof value.approved === "boolean"
  );
}

export function isSiteFullContext(value: unknown): value is SiteFullContext {
  return (
    isRecord(value) &&
    isSiteContextHead(value) &&
    isRecord(Reflect.get(value, "world")) &&
    isRecord(Reflect.get(value, "plan")) &&
    typeof Reflect.get(value, "locked_constraint_count") === "number" &&
    Array.isArray(Reflect.get(value, "activity"))
  );
}

export function isSiteFullContextResponse(value: unknown): value is SiteFullContextResponse {
  if (isSiteApiFailure(value)) return true;
  return isRecord(value) && value.ok === true && isSiteFullContext(value.context);
}

export type SiteRoomContextSource = RoomContext;

export type SiteRoomStateSource = Pick<SiteRoomState, "activity" | "briefings">;
