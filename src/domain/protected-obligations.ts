import type { PlanSnapshot } from "./schemas.js";

export type ProtectedPlanObligationViolation =
  | Readonly<{
      kind: "critical_assumption";
      assumptionId: string;
      issue: "missing" | "demoted";
    }>
  | Readonly<{
      kind: "checkpoint";
      checkpointId: string;
      issue: "missing";
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "missing";
    }>
  | Readonly<{
      kind: "task_checkpoint";
      taskId: string;
      checkpointId: string;
      issue: "relationship_missing";
    }>;

/**
 * The initial server-authored plan is the authority for obligations an agent may
 * not erase. Operators can still revise operational detail, but every subsequent
 * plan must retain critical assumption identities, checkpoint identities, and the
 * baseline task-to-checkpoint safety links.
 */
export function findProtectedPlanObligationViolations(
  baseline: PlanSnapshot,
  candidate: PlanSnapshot,
): readonly ProtectedPlanObligationViolation[] {
  const violations: ProtectedPlanObligationViolation[] = [];
  const assumptionsById = new Map(
    candidate.assumptions.map((assumption) => [assumption.id, assumption]),
  );
  const checkpointIds = new Set(candidate.checkpoints.map((checkpoint) => checkpoint.id));
  const tasksById = new Map(candidate.tasks.map((task) => [task.id, task]));

  for (const required of baseline.assumptions) {
    if (!required.critical) continue;
    const candidateAssumption = assumptionsById.get(required.id);
    if (!candidateAssumption) {
      violations.push({
        kind: "critical_assumption",
        assumptionId: required.id,
        issue: "missing",
      });
    } else if (!candidateAssumption.critical) {
      violations.push({
        kind: "critical_assumption",
        assumptionId: required.id,
        issue: "demoted",
      });
    }
  }

  for (const required of baseline.checkpoints) {
    if (!checkpointIds.has(required.id)) {
      violations.push({ kind: "checkpoint", checkpointId: required.id, issue: "missing" });
    }
  }

  for (const required of baseline.tasks) {
    if (required.requiredCheckpointIds.length === 0) continue;
    const candidateTask = tasksById.get(required.id);
    if (!candidateTask) {
      violations.push({ kind: "task", taskId: required.id, issue: "missing" });
      continue;
    }

    const candidateCheckpointIds = new Set(candidateTask.requiredCheckpointIds);
    for (const checkpointId of required.requiredCheckpointIds) {
      if (!candidateCheckpointIds.has(checkpointId)) {
        violations.push({
          kind: "task_checkpoint",
          taskId: required.id,
          checkpointId,
          issue: "relationship_missing",
        });
      }
    }
  }

  return violations;
}
