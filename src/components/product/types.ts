import type { ReactNode } from "react";

export type ProductTone = "neutral" | "info" | "warning" | "critical" | "positive";

export interface RevisionBeltModel {
  readonly worldRevision: number;
  readonly planRevision: number;
  readonly statusLabel: string;
  readonly statusTone: ProductTone;
  readonly updatedLabel: string;
}

export type ProductConnectionState = "connecting" | "live" | "reconnecting" | "offline";

export interface SiteHeaderModel {
  readonly siteName: string;
  readonly operationLabel: string;
  readonly shiftWindowLabel: string;
  readonly connectionState: ProductConnectionState;
  readonly connectionLabel: string;
  readonly revisions: RevisionBeltModel;
}

export type WebMcpAvailability = "unsupported" | "registering" | "ready" | "error";

export interface WebMcpStatusModel {
  readonly availability: WebMcpAvailability;
  readonly label: string;
  readonly detail: string;
  readonly exactPrompt: string;
  readonly registeredToolCount: number;
  readonly browserHint: string;
}

export interface WebMcpStatusActions {
  readonly onCopyPrompt: (prompt: string) => void | Promise<void>;
  readonly onOpenInspector: () => void;
  readonly onOpenCompanion?: () => void;
}

export interface DecisionSignal {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly tone: ProductTone;
}

export interface DecisionAction {
  readonly label: string;
  readonly detail: string;
  readonly controlId?: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onAction: () => void;
}

export interface DecisionRailModel {
  readonly eyebrow: string;
  readonly outcomeLabel: string;
  readonly outcomeSummary: string;
  readonly outcomeTone: ProductTone;
  readonly signals: readonly DecisionSignal[];
  readonly nextAction: DecisionAction;
}

export interface StaleProposalModel {
  readonly proposalLabel: string;
  readonly proposalWorldRevision: number;
  readonly currentWorldRevision: number;
  readonly rejectionSummary: string;
  readonly changedRealityLabel: string;
  readonly replanLabel: string;
  readonly pending: boolean;
  readonly onReadWorldAndReplan: () => void;
  readonly onInspectWorldChange: () => void;
}

export type MetricTrend = "improved" | "worsened" | "unchanged" | "informational";

export interface MetricDisplayValue {
  readonly value: string;
  readonly unit?: string;
  readonly accessibleLabel?: string;
}

export interface MetricComparisonItem {
  readonly id: string;
  readonly label: string;
  readonly baseline: MetricDisplayValue;
  readonly proposal: MetricDisplayValue;
  readonly deltaLabel: string;
  readonly trend: MetricTrend;
}

export interface MetricComparisonModel {
  readonly baselineLabel: string;
  readonly proposalLabel: string;
  readonly proposalAvailable: boolean;
  readonly items: readonly MetricComparisonItem[];
}

export interface PlaybackSpeedOption {
  readonly value: number;
  readonly label: string;
}

export interface TimelineModel {
  readonly minimum: number;
  readonly maximum: number;
  readonly current: number;
  readonly step: number;
  readonly startLabel: string;
  readonly currentLabel: string;
  readonly endLabel: string;
  readonly ariaValueText: string;
  readonly isPlaying: boolean;
  readonly speed: number;
  readonly speedOptions: readonly PlaybackSpeedOption[];
  readonly onSeek: (value: number) => void;
  readonly onPlayPause: () => void;
  readonly onStepBackward: () => void;
  readonly onStepForward: () => void;
  readonly onSpeedChange: (value: number) => void;
}

export interface GateConstraintControl {
  readonly id: string;
  readonly label: string;
  readonly state: "open" | "closed";
  readonly locked: boolean;
  readonly detail: string;
  readonly pending: boolean;
  readonly onSetState: (state: "open" | "closed") => void;
}

export interface SidewalkConstraintControl {
  readonly id: string;
  readonly label: string;
  readonly access: "open" | "closed";
  readonly locked: boolean;
  readonly detail: string;
  readonly pending: boolean;
  readonly onSetAccess: (access: "open" | "closed") => void;
}

export interface BarrierConstraintControl {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
  readonly positionLabel: string;
  readonly locked: boolean;
  readonly detail: string;
  readonly pending: boolean;
  readonly onPositionChange: (value: number) => void;
  readonly onCommitPosition: () => void;
}

export interface SpatialNoteControl {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly maximumLength: number;
  readonly placementLabel: string;
  readonly isPlacing: boolean;
  readonly detail: string;
  readonly pending: boolean;
  readonly onValueChange: (value: string) => void;
  readonly onBeginPlacement: () => void;
  readonly onCancelPlacement: () => void;
}

interface FieldQuestionControlBase {
  readonly id: string;
  readonly question: string;
  readonly targetLabel: string;
  readonly note: string;
  readonly maximumNoteLength: number;
  readonly pending: boolean;
  readonly onNoteChange: (value: string) => void;
  readonly onFocus: () => void;
  readonly onSubmit: () => void;
}

export type FieldQuestionControl =
  | (FieldQuestionControlBase & {
      readonly kind: "ground_condition";
      readonly condition:
        "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable";
      readonly vehicleAccess: "open" | "closed";
      readonly onConditionChange: (
        value: "paved" | "compacted" | "firm" | "gravel" | "soft" | "waterlogged" | "unstable",
      ) => void;
      readonly onVehicleAccessChange: (value: "open" | "closed") => void;
    })
  | (FieldQuestionControlBase & {
      readonly kind: "gate_availability";
      readonly state: "open" | "closed";
      readonly onStateChange: (value: "open" | "closed") => void;
    });

export interface ConstraintEditorModel {
  readonly fieldQuestion?: FieldQuestionControl | undefined;
  readonly gateB: GateConstraintControl;
  readonly publicSidewalk: SidewalkConstraintControl;
  readonly barrier: BarrierConstraintControl;
  readonly spatialNote: SpatialNoteControl;
}

export type ApprovalState = "blocked" | "ready" | "approving" | "approved";

export interface ApprovalModel {
  readonly state: ApprovalState;
  readonly planLabel: string;
  readonly statusLabel: string;
  readonly summary: string;
  readonly checklist: readonly string[];
  readonly disabledReason: string;
  readonly approvedByLabel: string;
  readonly onApprove: () => void;
  readonly onOpenBriefing: () => void;
}

export interface ExactUndoModel {
  readonly available: boolean;
  readonly label: string;
  readonly detail: string;
  readonly pending: boolean;
  readonly onUndo: () => void;
}

export interface ShiftBriefingModel {
  readonly title: string;
  readonly shiftWindowLabel: string;
  readonly objective: string;
  readonly arrivalSequence: readonly string[];
  readonly siteControls: readonly string[];
  readonly stopWorkTriggers: readonly string[];
  readonly approvalLabel: string;
  readonly revisionLabel: string;
}

export interface BriefingDrawerModel {
  readonly open: boolean;
  readonly briefing: ShiftBriefingModel;
  readonly onClose: () => void;
  readonly onCopyBriefing: () => void | Promise<void>;
}

export type ToolCallStatus = "running" | "succeeded" | "rejected" | "failed";

export interface ToolCallRecord {
  readonly id: string;
  readonly toolName: string;
  readonly status: ToolCallStatus;
  readonly statusLabel: string;
  readonly summary: string;
  readonly timestampLabel: string;
  readonly revisionLabel: string;
  readonly affectedObjectLabels: readonly string[];
  readonly inputPreview: string;
  readonly outputPreview: string;
}

export interface AuditRecord {
  readonly id: string;
  readonly actorLabel: string;
  readonly actionLabel: string;
  readonly timestampLabel: string;
  readonly revisionLabel: string;
}

export interface InspectorField {
  readonly label: string;
  readonly value: string;
}

export interface InspectorDrawerModel {
  readonly open: boolean;
  readonly registeredToolNames: readonly string[];
  readonly toolCalls: readonly ToolCallRecord[];
  readonly hazardEvidence?: {
    readonly episodeId: string;
    readonly label: string;
    readonly summary: string;
    readonly rawEvents: readonly {
      readonly id: string;
      readonly kindLabel: string;
      readonly severity: "warning" | "critical";
      readonly timeLabel: string;
      readonly durationLabel: string;
      readonly message: string;
      readonly clearanceLabel?: string;
    }[];
  };
  readonly auditRecords: readonly AuditRecord[];
  readonly fingerprintFields: readonly InspectorField[];
  readonly onClose: () => void;
}

export type GuideStepState = "upcoming" | "current" | "complete";

export interface GuideStep {
  readonly id: string;
  readonly controlId: string;
  readonly label: string;
  readonly detail: string;
  readonly state: GuideStepState;
}

export interface GuideStripModel {
  readonly visible: boolean;
  readonly steps: readonly GuideStep[];
  readonly onDismiss: () => void;
}

export interface ProductShellProps {
  readonly workspaceRole?: "human" | "agent";
  readonly header: SiteHeaderModel;
  readonly webMcp: WebMcpStatusModel;
  readonly webMcpActions: WebMcpStatusActions;
  readonly decision: DecisionRailModel;
  readonly metrics: MetricComparisonModel;
  readonly timeline: TimelineModel;
  readonly constraints: ConstraintEditorModel;
  readonly approval: ApprovalModel;
  readonly exactUndo: ExactUndoModel;
  readonly briefingDrawer: BriefingDrawerModel;
  readonly inspectorDrawer: InspectorDrawerModel;
  readonly guide: GuideStripModel;
  readonly liveMessage: string;
  readonly canvas: ReactNode;
  readonly staleProposal?: StaleProposalModel;
  readonly onResetWorkspace?: () => void;
  readonly className?: string;
}
