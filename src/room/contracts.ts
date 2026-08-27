import type {
  GroundCondition,
  PlanProposal,
  PointMm,
  ProposalFreshness,
  RobustnessReport,
  ShiftPlan,
  SimulationReport,
  SiteWorld,
  WorldEvent,
} from "../spatial/index.js";

export type ActorKind = "human" | "agent" | "system";

export interface RoomActor {
  readonly id: string;
  readonly name: string;
  readonly kind: ActorKind;
}

export interface RoomAuthorityPolicy {
  readonly id: string;
  readonly version: number;
  readonly actors: readonly RoomActor[];
}

export interface SiteRoomSeed {
  readonly authorityPolicy: RoomAuthorityPolicy;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly world: SiteWorld;
  readonly plan: ShiftPlan;
}

export interface CompensationLink {
  readonly compensatesActivityId: string;
  readonly restoredFromRevision: number;
  readonly restoredSnapshotDigest: string;
}

export interface WorldRevisionRecord {
  readonly revision: number;
  readonly snapshot: SiteWorld;
  readonly snapshotDigest: string;
  readonly createdAt: string;
  readonly createdBy: RoomActor;
  readonly reason: string;
  readonly sourceEvent?: WorldEvent;
  readonly compensation?: CompensationLink;
}

export interface PlanRevisionRecord {
  readonly revision: number;
  readonly worldRevision: number;
  readonly snapshot: ShiftPlan;
  readonly snapshotDigest: string;
  readonly createdAt: string;
  readonly createdBy: RoomActor;
  readonly reason: string;
  readonly kind: "baseline" | "proposal" | "compensation";
  readonly proposalId?: string;
  readonly compensation?: CompensationLink;
}

export interface ProposalRecord {
  readonly proposal: PlanProposal;
  readonly createdBy: RoomActor;
  readonly worldDigest: string;
  readonly parentPlanDigest: string;
  readonly proposedPlanDigest: string;
  readonly recordDigest: string;
  readonly restoration?: {
    readonly sourceProposalId: string;
    readonly compensatesActivityId: string;
  };
}

export interface RehearsalArtifact {
  readonly id: string;
  readonly proposalId?: string;
  readonly occurredAt: string;
  readonly createdBy: RoomActor;
  readonly siteDigest: string;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly worldDigest: string;
  readonly planDigest: string;
  readonly report: SimulationReport;
  readonly resultDigest: string;
}

/**
 * Immutable evidence that the exact candidate W/P survived the complete,
 * server-owned operational-v1 condition matrix.
 */
export interface RobustnessArtifact {
  readonly id: string;
  readonly proposalId: string;
  readonly occurredAt: string;
  readonly createdBy: RoomActor & { readonly kind: "agent" };
  readonly siteDigest: string;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly worldDigest: string;
  readonly planDigest: string;
  readonly report: RobustnessReport;
  readonly resultDigest: string;
}

export type FieldQuestionKind = "ground_condition" | "gate_availability";

export type FieldQuestionAnswer =
  | {
      readonly kind: "ground_condition";
      readonly condition: GroundCondition;
      readonly vehicleAccess: "open" | "closed";
      readonly note: string;
    }
  | {
      readonly kind: "gate_availability";
      readonly state: "open" | "closed";
      readonly note: string;
    };

export type FieldQuestionAllowedAnswers =
  | {
      readonly kind: "ground_condition";
      readonly conditions: readonly GroundCondition[];
      readonly vehicleAccess: readonly ["open", "closed"];
    }
  | {
      readonly kind: "gate_availability";
      readonly states: readonly ["open", "closed"];
    };

export interface FieldQuestionAnswerRecord {
  readonly value: FieldQuestionAnswer;
  readonly answeredAt: string;
  readonly answeredBy: RoomActor & { readonly kind: "human" };
  readonly worldEventId: string;
  readonly worldRevision: number;
  readonly answerDigest: string;
}

/**
 * Server-grounded request for field truth. Agents may create this record but
 * only a human answer can turn it into a locked physical-world constraint.
 */
export interface FieldQuestion {
  readonly id: string;
  readonly kind: FieldQuestionKind;
  readonly question: string;
  readonly targetId: string;
  readonly targetName: string;
  readonly position: PointMm;
  readonly allowedAnswers: FieldQuestionAllowedAnswers;
  readonly askedAt: string;
  readonly askedBy: RoomActor & { readonly kind: "agent" };
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly questionDigest: string;
  readonly status: "pending" | "answered";
  readonly answer?: FieldQuestionAnswerRecord;
}

export interface ReviewRequest {
  readonly id: string;
  readonly occurredAt: string;
  readonly requestedBy: RoomActor;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly proposalId: string;
  readonly proposalRecordDigest: string;
  readonly rehearsalArtifactId: string;
  readonly robustnessArtifactId: string;
  readonly fingerprint: string;
  readonly note: string;
}

export interface PlanApproval {
  readonly id: string;
  readonly requestId: string;
  readonly occurredAt: string;
  readonly approvedBy: RoomActor & { readonly kind: "human" };
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly proposalId: string;
  readonly proposalRecordDigest: string;
  readonly rehearsalArtifactId: string;
  readonly robustnessArtifactId: string;
  readonly fingerprint: string;
  readonly note: string;
}

export type ActivityType =
  | "room_initialized"
  | "field_question_asked"
  | "proposal_created"
  | "rehearsal_recorded"
  | "robustness_recorded"
  | "world_changed"
  | "review_requested"
  | "plan_approved"
  | "plan_compensated"
  | "world_compensated"
  | "briefing_generated";

export interface ReversibleChange {
  readonly kind: "world" | "plan";
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly label: string;
}

export interface RoomActivity {
  readonly id: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly actor: RoomActor;
  readonly type: ActivityType;
  readonly summary: string;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly proposalId?: string;
  readonly rehearsalArtifactId?: string;
  readonly robustnessArtifactId?: string;
  readonly reviewRequestId?: string;
  readonly approvalId?: string;
  readonly fieldQuestionId?: string;
  /** Binds decision metadata, including notes and timestamps, to its exact activity row. */
  readonly subjectDigest?: string;
  readonly reversibleChange?: ReversibleChange;
  readonly compensatesActivityId?: string;
}

export interface ShiftBriefing {
  readonly id: string;
  readonly generatedAt: string;
  readonly generatedBy: RoomActor;
  readonly siteId: string;
  readonly siteName: string;
  readonly planTitle: string;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly proposalId: string;
  readonly proposalRecordDigest: string;
  readonly approvalId: string;
  readonly rehearsalArtifactId: string;
  readonly robustnessArtifactId: string;
  readonly fingerprint: string;
  readonly lines: readonly string[];
}

export interface SiteRoomState {
  readonly version: 2;
  readonly authorityPolicy: RoomAuthorityPolicy;
  readonly siteDigest: string;
  readonly worldHistory: readonly WorldRevisionRecord[];
  readonly planHistory: readonly PlanRevisionRecord[];
  readonly proposalHistory: readonly ProposalRecord[];
  readonly rehearsalHistory: readonly RehearsalArtifact[];
  readonly robustnessHistory: readonly RobustnessArtifact[];
  readonly fieldQuestions: readonly FieldQuestion[];
  readonly reviewRequests: readonly ReviewRequest[];
  readonly approvals: readonly PlanApproval[];
  readonly briefings: readonly ShiftBriefing[];
  readonly activity: readonly RoomActivity[];
}

export interface SiteRoomStateStamp {
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly worldHistoryLength: number;
  readonly planHistoryLength: number;
  readonly proposalCount: number;
  readonly rehearsalCount: number;
  readonly robustnessCount: number;
  readonly fieldQuestionCount: number;
  readonly reviewRequestCount: number;
  readonly approvalCount: number;
  readonly briefingCount: number;
  readonly activityCount: number;
}

export interface RoomContext {
  readonly siteDigest: string;
  readonly world: WorldRevisionRecord;
  readonly plan: PlanRevisionRecord;
  readonly baselinePlan: PlanRevisionRecord;
  readonly activeProposal?: ProposalRecord;
  readonly proposalFreshness?: ProposalFreshness;
  readonly baselineRehearsal?: RehearsalArtifact;
  readonly candidateRehearsal?: RehearsalArtifact;
  readonly latestRehearsal?: RehearsalArtifact;
  readonly currentRobustness?: RobustnessArtifact;
  readonly fieldQuestions: readonly FieldQuestion[];
  readonly pendingFieldQuestion?: FieldQuestion;
  readonly currentReviewRequest?: ReviewRequest;
  readonly currentApproval?: PlanApproval;
  readonly latestReversibleChange?: ReversibleRoomChange;
  readonly lockedConstraintCount: number;
}

export type RoomValidationIssue = Readonly<{
  path: readonly (string | number)[];
  message: string;
}>;

export type RoomFailure =
  | Readonly<{ code: "validation_failed"; issues: readonly RoomValidationIssue[] }>
  | Readonly<{
      code: "revision_conflict";
      resource: "world" | "plan";
      expected: number;
      actual: number;
    }>
  | Readonly<{
      code: "plan_stale";
      planWorldRevision: number;
      currentWorldRevision: number;
      proposalId?: string;
      reasons: readonly string[];
    }>
  | Readonly<{ code: "not_found"; resource: string; id: string }>
  | Readonly<{ code: "invalid_operation"; message: string }>
  | Readonly<{ code: "actor_not_authorized"; actorId: string; actorKind: ActorKind }>
  | Readonly<{ code: "human_world_edit_required"; actorKind: ActorKind }>
  | Readonly<{ code: "agent_proposal_required"; actorKind: ActorKind }>
  | Readonly<{ code: "human_approval_required"; actorKind: ActorKind }>
  | Readonly<{ code: "rehearsal_required"; reason: "missing" | "rejected" }>
  | Readonly<{
      code: "robustness_required";
      reason: "missing" | "stale" | "rejected";
    }>
  | Readonly<{ code: "review_request_stale"; requestId: string }>
  | Readonly<{ code: "approval_required" }>
  | Readonly<{ code: "already_approved"; approvalId: string }>
  | Readonly<{ code: "no_reversible_change" }>
  | Readonly<{
      code: "target_change_mismatch";
      targetActivityId: string;
      latestReversibleActivityId: string;
    }>
  | Readonly<{
      code: "undo_not_permitted";
      actorKind: ActorKind;
      targetActivityId: string;
      reason: string;
    }>;

export type RoomResult<T> =
  Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: RoomFailure }>;

export interface ReversibleRoomChange {
  readonly activityId: string;
  readonly kind: "world" | "plan";
  readonly label: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly actor: RoomActor;
  readonly agentUndoAllowed: boolean;
}

export interface UndoReceipt {
  readonly activityId: string;
  readonly kind: "world" | "plan";
  readonly restoredFromRevision: number;
  readonly restoredAsRevision: number;
  readonly compensatedActivityId: string;
}
