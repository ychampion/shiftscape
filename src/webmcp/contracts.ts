export type JsonPrimitive = boolean | number | string | null;

export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Compact JSON returned directly to the calling browser agent. */
export interface ShiftToolResult {
  readonly ok: boolean;
  readonly [key: string]: JsonValue;
}

export interface ShiftApiRequestOptions {
  readonly signal: AbortSignal;
}

export interface ReadShiftContextInput {
  readonly known_world_revision?: number;
  readonly include?: readonly ("activity" | "assumptions" | "gates" | "plan" | "world")[];
}

export interface PlanTaskInput {
  readonly task_id: string;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly zone_id?: string;
  readonly assignee_ids: readonly string[];
  readonly asset_ids: readonly string[];
  readonly required_skills: readonly string[];
  readonly required_checkpoint_ids: readonly string[];
  readonly depends_on_task_ids: readonly string[];
  readonly demand_id?: string;
  readonly quantity?: number;
}

export interface PlanAssumptionInput {
  readonly assumption_id: string;
  readonly text: string;
  readonly critical: boolean;
}

export interface PlanCheckpointInput {
  readonly checkpoint_id: string;
  readonly label: string;
}

export interface PlanProposalInput {
  readonly plan_id: string;
  readonly title: string;
  readonly objective: string;
  readonly tasks: readonly PlanTaskInput[];
  readonly assumptions: readonly PlanAssumptionInput[];
  readonly checkpoints: readonly PlanCheckpointInput[];
}

export interface PlanMutationPreconditions {
  readonly operation_id: string;
  readonly expected_world_revision: number;
  readonly expected_plan_revision: number;
}

export interface ProposeShiftPlanInput extends PlanMutationPreconditions {
  readonly plan: PlanProposalInput;
  readonly reason: string;
}

export type PlanChangeInput =
  | {
      readonly kind: "upsert_task";
      readonly task: PlanTaskInput;
    }
  | {
      readonly kind: "remove_task";
      readonly task_id: string;
    }
  | {
      readonly kind: "upsert_assumption";
      readonly assumption: PlanAssumptionInput;
    }
  | {
      readonly kind: "remove_assumption";
      readonly assumption_id: string;
    }
  | {
      readonly kind: "upsert_checkpoint";
      readonly checkpoint: PlanCheckpointInput;
    }
  | {
      readonly kind: "remove_checkpoint";
      readonly checkpoint_id: string;
    };

export interface ReviseShiftPlanInput extends PlanMutationPreconditions {
  readonly reason: string;
  readonly changes: readonly PlanChangeInput[];
}

export interface ExactPlanInput {
  readonly expected_world_revision: number;
  readonly expected_plan_revision: number;
}

export interface InspectConflictsInput extends ExactPlanInput {
  readonly include_advisories?: boolean;
}

export type SimulationDisruptionInput =
  | {
      readonly type: "task_delay";
      readonly task_id: string;
      readonly delay_minutes: number;
    }
  | {
      readonly type: "zone_closure";
      readonly zone_id: string;
      readonly at_minute: number;
    };

export interface RunShiftSimulationInput extends PlanMutationPreconditions {
  readonly scenario: {
    readonly scenario_id: string;
    readonly name: string;
    readonly disruptions: readonly SimulationDisruptionInput[];
  };
  readonly seed: number;
}

export interface AttachShiftEvidenceInput extends PlanMutationPreconditions {
  readonly assumption_id: string;
  readonly evidence_summary: string;
  readonly source_uri?: string;
}

export interface UndoLastPlanChangeInput extends PlanMutationPreconditions {
  readonly target_change_id: string;
  readonly reason: string;
}

export interface RequestShiftApprovalInput extends PlanMutationPreconditions {
  readonly plan_digest: string;
  readonly note?: string;
}

export interface ReadApprovedBriefingInput extends ExactPlanInput {
  readonly format?: "structured" | "text";
}

export interface ShiftApi {
  readShiftContext(
    input: ReadShiftContextInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  proposeShiftPlan(
    input: ProposeShiftPlanInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  reviseShiftPlan(
    input: ReviseShiftPlanInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  inspectConflicts(
    input: InspectConflictsInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  runShiftSimulation(
    input: RunShiftSimulationInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  attachShiftEvidence(
    input: AttachShiftEvidenceInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  undoLastPlanChange(
    input: UndoLastPlanChangeInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  requestShiftApproval(
    input: RequestShiftApprovalInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
  readApprovedBriefing(
    input: ReadApprovedBriefingInput,
    options: ShiftApiRequestOptions,
  ): Promise<ShiftToolResult>;
}
