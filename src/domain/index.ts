export { detectConflicts } from "./conflicts.js";
export {
  digestPlanRevision,
  digestRehearsalArtifact,
  isAcceptedRehearsal,
  ShiftEngine,
} from "./engine.js";
export type {
  DomainFailure,
  DomainResult,
  EngineStateStamp,
  PlanAssessment,
  ReversiblePlanChange,
  UndoResult,
  ValidationIssue,
} from "./engine.js";
export * from "./schemas.js";
