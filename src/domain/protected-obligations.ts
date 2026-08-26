import type { PlanSnapshot } from "./schemas.js";

export type ProtectedPlanObligationViolation =
  | Readonly<{
      kind: "critical_assumption";
      assumptionId: string;
      issue: "missing" | "demoted";
    }>
  | Readonly<{
      kind: "critical_assumption";
      assumptionId: string;
      issue: "modified";
      field: "text";
    }>
  | Readonly<{
      kind: "checkpoint";
      checkpointId: string;
      issue: "missing";
    }>
  | Readonly<{
      kind: "checkpoint";
      checkpointId: string;
      issue: "modified";
      field: "label";
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "missing";
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "modified";
      field: "zone_id";
    }>
  | Readonly<{
      kind: "task_relationship";
      taskId: string;
      relationship: "asset" | "skill" | "dependency" | "checkpoint";
      requiredValue: string;
      issue: "relationship_missing";
    }>;

/**
 * The initial server-authored plan is the authority for obligations an agent may
 * not erase or redefine. Operators can still revise scheduling and assignment
 * detail, but every subsequent plan must retain the baseline definitions and the
 * relationships that give protected maintenance tasks their safety meaning.
 */
export function findProtectedPlanObligationViolations(
  baseline: PlanSnapshot,
  candidate: PlanSnapshot,
): readonly ProtectedPlanObligationViolation[] {
  const violations: ProtectedPlanObligationViolation[] = [];
  const assumptionsById = new Map(
    candidate.assumptions.map((assumption) => [assumption.id, assumption]),
  );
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
    if (candidateAssumption && candidateAssumption.text !== required.text) {
      violations.push({
        kind: "critical_assumption",
        assumptionId: required.id,
        issue: "modified",
        field: "text",
      });
    }
  }

  for (const required of baseline.checkpoints) {
    const candidateCheckpoint = candidate.checkpoints.find(
      (checkpoint) => checkpoint.id === required.id,
    );
    if (!candidateCheckpoint) {
      violations.push({ kind: "checkpoint", checkpointId: required.id, issue: "missing" });
    } else if (candidateCheckpoint.label !== required.label) {
      violations.push({
        kind: "checkpoint",
        checkpointId: required.id,
        issue: "modified",
        field: "label",
      });
    }
  }

  for (const required of baseline.tasks) {
    if (required.requiredCheckpointIds.length === 0) continue;
    const candidateTask = tasksById.get(required.id);
    if (!candidateTask) {
      violations.push({ kind: "task", taskId: required.id, issue: "missing" });
      continue;
    }

    if (candidateTask.zoneId !== required.zoneId) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "zone_id",
      });
    }

    for (const [relationship, requiredValues, candidateValues] of [
      ["asset", required.assetIds, candidateTask.assetIds],
      ["skill", required.requiredSkills, candidateTask.requiredSkills],
      ["dependency", required.dependsOnTaskIds, candidateTask.dependsOnTaskIds],
      ["checkpoint", required.requiredCheckpointIds, candidateTask.requiredCheckpointIds],
    ] as const) {
      const candidateValueSet = new Set(candidateValues);
      for (const requiredValue of requiredValues) {
        if (candidateValueSet.has(requiredValue)) continue;
        violations.push({
          kind: "task_relationship",
          taskId: required.id,
          relationship,
          requiredValue,
          issue: "relationship_missing",
        });
      }
    }
  }

  return violations;
}
