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
  ShiftBriefing,
  WorldRevisionRecord,
} from "../room/contracts";
import {
  PlanApprovalSchema,
  PlanRevisionRecordSchema,
  ProposalRecordSchema,
  RehearsalArtifactSchema,
  RobustnessArtifactSchema,
  FieldQuestionSchema,
  ReviewRequestSchema,
  RoomActivitySchema,
  ShiftBriefingSchema,
  WorldRevisionRecordSchema,
} from "../room/schemas";
import type { ProposalFreshness } from "../spatial/contracts";
import type { SiteFullContext } from "../api/site-contracts";

const roomPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const roomStorageKey = "shiftscape.capability-room";
const humanCapabilityStoragePrefix = "shiftscape.human-capability.";

export interface SiteRoomSession {
  readonly roomId: string;
  readonly humanCapability: string;
}

export interface AgentCompanionSession {
  readonly roomId: string;
  readonly role: "agent";
}

export interface SiteWorkspaceContext {
  readonly siteDigest: string;
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly planWorldRevision: number;
  readonly proposalRevision?: number;
  readonly proposalFresh: boolean;
  readonly approved: boolean;
  readonly world: WorldRevisionRecord;
  readonly plan: PlanRevisionRecord;
  readonly baselinePlan?: PlanRevisionRecord;
  readonly activeProposal?: ProposalRecord;
  readonly proposalFreshness?: ProposalFreshness;
  readonly latestRehearsal?: RehearsalArtifact;
  readonly baselineRehearsal?: RehearsalArtifact;
  readonly candidateRehearsal?: RehearsalArtifact;
  readonly currentRobustness?: RobustnessArtifact;
  readonly fieldQuestions: readonly FieldQuestion[];
  readonly pendingFieldQuestion?: FieldQuestion;
  readonly currentReviewRequest?: ReviewRequest;
  readonly currentApproval?: PlanApproval;
  readonly latestReversibleChange?: ReversibleRoomChange;
  readonly latestBriefing?: ShiftBriefing;
  readonly lockedConstraintCount: number;
  readonly activity: readonly RoomActivity[];
}

function createUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createHumanCapability(): string {
  if (typeof crypto.getRandomValues !== "function") {
    throw new Error("Secure browser randomness is required to create a site-room capability.");
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function resolveHumanCapability(storage: Storage, roomId: string): string {
  const key = `${humanCapabilityStoragePrefix}${roomId}`;
  const stored = storage.getItem(key);
  if (stored && /^[a-f0-9]{64}$/.test(stored)) return stored;
  const capability = createHumanCapability();
  storage.setItem(key, capability);
  return capability;
}

export function isValidSiteRoomId(value: string | null): value is string {
  return value !== null && roomPattern.test(value);
}

export function resolveSiteRoom(location: Location, storage: Storage): string {
  const requested = new URLSearchParams(location.search).get("room");
  const stored = storage.getItem(roomStorageKey);
  const roomId = isValidSiteRoomId(requested) ? requested : isValidSiteRoomId(stored) ? stored : "";

  if (roomId) storage.setItem(roomStorageKey, roomId);
  if (roomId && requested !== roomId) {
    const url = new URL(location.href);
    url.searchParams.set("room", roomId);
    history.replaceState(null, "", url);
  }
  return roomId;
}

export function resolveSiteRoomSession(
  location: Location,
  storage: Storage,
): SiteRoomSession | undefined {
  const roomId = resolveSiteRoom(location, storage);
  if (!roomId) return undefined;
  return { roomId, humanCapability: resolveHumanCapability(storage, roomId) };
}

export function isAgentCompanionLocation(location: Location): boolean {
  return new URL(location.href).pathname === "/companion";
}

/** Resolve an agent-only room bearer without reading or writing human-capability storage. */
export function resolveAgentCompanionSession(
  location: Location,
): AgentCompanionSession | undefined {
  if (!isAgentCompanionLocation(location)) return undefined;
  const roomId = new URL(location.href).searchParams.get("room");
  return isValidSiteRoomId(roomId) ? { roomId, role: "agent" } : undefined;
}

/** Builds a minimal agent bearer URL. Human authority remains localStorage/header-only. */
export function createAgentCompanionUrl(location: Location, roomId: string): string {
  if (!isValidSiteRoomId(roomId)) throw new TypeError("Cannot share an invalid site room handle.");
  const url = new URL("/companion", location.origin);
  url.searchParams.set("room", roomId);
  return url.toString();
}

export function persistSiteRoomSession(
  location: Location,
  storage: Storage,
  roomId: string,
  humanCapability: string,
): SiteRoomSession {
  if (!isValidSiteRoomId(roomId) || !/^[a-f0-9]{64}$/.test(humanCapability)) {
    throw new TypeError("Workspace provisioning returned an invalid room session.");
  }
  storage.setItem(roomStorageKey, roomId);
  storage.setItem(`${humanCapabilityStoragePrefix}${roomId}`, humanCapability);
  const url = new URL(location.href);
  url.searchParams.set("room", roomId);
  history.replaceState(null, "", url);
  return { roomId, humanCapability };
}

/**
 * Starts over without rewriting a room's append-only history or reusing its
 * revision namespace. The prior capability URL remains an exact audit record.
 */
export function createFreshSiteRoomUrl(location: Location, storage: Storage): string {
  storage.removeItem(roomStorageKey);
  const url = new URL(location.href);
  url.searchParams.delete("room");
  return url.toString();
}

export function createSiteOperationId(action: string): string {
  const safeAction = action
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `ui-${safeAction || "site-action"}-${createUuid()}`;
}

function camelKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase());
}

export function fromSiteWireValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromSiteWireValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [camelKey(key), fromSiteWireValue(child)]),
  );
}

function parseFreshness(value: unknown): ProposalFreshness {
  const candidate = fromSiteWireValue(value);
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new TypeError("Site context contains an invalid proposal freshness record.");
  }
  const record = candidate as Record<string, unknown>;
  const reasons = record.reasons;
  if (
    typeof record.fresh !== "boolean" ||
    !Number.isSafeInteger(record.expectedWorldRevision) ||
    !Number.isSafeInteger(record.actualWorldRevision) ||
    !Number.isSafeInteger(record.expectedPlanRevision) ||
    !Number.isSafeInteger(record.actualPlanRevision) ||
    !Array.isArray(reasons) ||
    !reasons.every((reason) => typeof reason === "string")
  ) {
    throw new TypeError("Site context contains an invalid proposal freshness record.");
  }
  return candidate as unknown as ProposalFreshness;
}

function parseReversibleChange(value: unknown): ReversibleRoomChange {
  const candidate = fromSiteWireValue(value);
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new TypeError("Site context contains an invalid reversible change.");
  }
  const record = candidate as Record<string, unknown>;
  const actor = record.actor;
  if (
    typeof record.activityId !== "string" ||
    (record.kind !== "world" && record.kind !== "plan") ||
    typeof record.label !== "string" ||
    !Number.isSafeInteger(record.fromRevision) ||
    !Number.isSafeInteger(record.toRevision) ||
    typeof record.agentUndoAllowed !== "boolean" ||
    actor === null ||
    typeof actor !== "object" ||
    Array.isArray(actor) ||
    typeof Reflect.get(actor, "id") !== "string" ||
    typeof Reflect.get(actor, "name") !== "string" ||
    !["human", "agent", "system"].includes(String(Reflect.get(actor, "kind")))
  ) {
    throw new TypeError("Site context contains an invalid reversible change.");
  }
  return candidate as unknown as ReversibleRoomChange;
}

function parseOptional<T>(value: unknown, parse: (input: unknown) => T): T | undefined {
  return value === undefined ? undefined : parse(fromSiteWireValue(value));
}

export function decodeSiteWorkspaceContext(wire: SiteFullContext): SiteWorkspaceContext {
  return {
    siteDigest: wire.site_digest,
    worldRevision: wire.world_revision,
    planRevision: wire.plan_revision,
    planWorldRevision: wire.plan_world_revision,
    ...(wire.proposal_revision === undefined ? {} : { proposalRevision: wire.proposal_revision }),
    proposalFresh: wire.proposal_fresh,
    approved: wire.approved,
    world: WorldRevisionRecordSchema.parse(fromSiteWireValue(wire.world)) as WorldRevisionRecord,
    plan: PlanRevisionRecordSchema.parse(fromSiteWireValue(wire.plan)) as PlanRevisionRecord,
    ...optionalField(
      "baselinePlan",
      parseOptional(
        wire.baseline_plan,
        (value) => PlanRevisionRecordSchema.parse(value) as PlanRevisionRecord,
      ),
    ),
    ...optionalField(
      "activeProposal",
      parseOptional(
        wire.active_proposal,
        (value) => ProposalRecordSchema.parse(value) as ProposalRecord,
      ),
    ),
    ...optionalField(
      "proposalFreshness",
      wire.proposal_freshness === undefined ? undefined : parseFreshness(wire.proposal_freshness),
    ),
    ...optionalField(
      "latestRehearsal",
      parseOptional(
        wire.latest_rehearsal,
        (value) => RehearsalArtifactSchema.parse(value) as RehearsalArtifact,
      ),
    ),
    ...optionalField(
      "baselineRehearsal",
      parseOptional(
        wire.baseline_rehearsal,
        (value) => RehearsalArtifactSchema.parse(value) as RehearsalArtifact,
      ),
    ),
    ...optionalField(
      "candidateRehearsal",
      parseOptional(
        wire.candidate_rehearsal,
        (value) => RehearsalArtifactSchema.parse(value) as RehearsalArtifact,
      ),
    ),
    ...optionalField(
      "currentRobustness",
      parseOptional(
        wire.current_robustness,
        (value) => RobustnessArtifactSchema.parse(value) as RobustnessArtifact,
      ),
    ),
    fieldQuestions: wire.field_questions.map(
      (question) => FieldQuestionSchema.parse(fromSiteWireValue(question)) as FieldQuestion,
    ),
    ...optionalField(
      "pendingFieldQuestion",
      parseOptional(
        wire.pending_field_question,
        (value) => FieldQuestionSchema.parse(value) as FieldQuestion,
      ),
    ),
    ...optionalField(
      "currentReviewRequest",
      parseOptional(
        wire.current_review_request,
        (value) => ReviewRequestSchema.parse(value) as ReviewRequest,
      ),
    ),
    ...optionalField(
      "currentApproval",
      parseOptional(
        wire.current_approval,
        (value) => PlanApprovalSchema.parse(value) as PlanApproval,
      ),
    ),
    ...optionalField(
      "latestReversibleChange",
      wire.latest_reversible_change === undefined
        ? undefined
        : parseReversibleChange(wire.latest_reversible_change),
    ),
    ...optionalField(
      "latestBriefing",
      parseOptional(
        wire.latest_briefing,
        (value) => ShiftBriefingSchema.parse(value) as ShiftBriefing,
      ),
    ),
    lockedConstraintCount: wire.locked_constraint_count,
    activity: wire.activity.map(
      (entry) => RoomActivitySchema.parse(fromSiteWireValue(entry)) as RoomActivity,
    ),
  };
}

function optionalField<TKey extends string, TValue>(
  key: TKey,
  value: TValue | undefined,
): { readonly [TField in TKey]?: TValue } {
  return value === undefined ? {} : ({ [key]: value } as { readonly [TField in TKey]: TValue });
}

export function formatRehearsalTime(second: number): string {
  const elapsed = Math.max(0, Math.round(second));
  const minutes = Math.floor(elapsed / 60);
  const seconds = elapsed % 60;
  return `T+${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = seconds / 60;
  return Number.isInteger(minutes) ? `${minutes} min` : `${minutes.toFixed(1)} min`;
}

export function formatDistance(millimetres: number | null): string {
  if (millimetres === null) return "—";
  return `${(millimetres / 1_000).toFixed(1)} m`;
}

export function formatSiteTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Recorded";
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

export function shortDigest(value: string): string {
  return value.length <= 16 ? value : `${value.slice(0, 8)}…${value.slice(-6)}`;
}
