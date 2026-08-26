import type { PlanSnapshot, WorldSnapshot } from "./schemas.js";

export type ProtectedTaskReason = "safety" | "demand" | "dependency";

export interface ProtectedTaskObligation {
  readonly taskId: string;
  readonly baselineTitle: string;
  readonly reasons: readonly ProtectedTaskReason[];
  readonly minimumDurationMinutes: number;
  readonly minimumQuantity?: number;
  readonly allowedZoneIds: readonly string[];
  readonly colocatedWithTaskIds: readonly string[];
  readonly requiredAssetKinds: readonly string[];
  readonly requiredSkills: readonly string[];
  readonly requiredCheckpointIds: readonly string[];
  readonly dependsOnTaskIds: readonly string[];
  readonly requiresZone: boolean;
  readonly requiresAssignee: boolean;
}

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
      field: "title" | "zone_id" | "demand_id" | "zone_assignment" | "assignee";
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "modified";
      field: "minimum_duration";
      minimumDurationMinutes: number;
      actualDurationMinutes: number;
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "modified";
      field: "minimum_quantity";
      minimumQuantity: number;
      actualQuantity: number;
    }>
  | Readonly<{
      kind: "task";
      taskId: string;
      issue: "modified";
      field: "allowed_zone";
      allowedZoneIds: readonly string[];
      actualZoneId: string;
    }>
  | Readonly<{
      kind: "task_relationship";
      taskId: string;
      relationship:
        "asset" | "asset_kind" | "skill" | "dependency" | "checkpoint" | "zone_colocation";
      requiredValue: string;
      issue: "relationship_missing";
    }>;

function protectedTaskReasons(
  baseline: PlanSnapshot,
): ReadonlyMap<string, Set<ProtectedTaskReason>> {
  const tasksById = new Map(baseline.tasks.map((task) => [task.id, task]));
  const reasonsByTaskId = new Map<string, Set<ProtectedTaskReason>>();
  for (const task of baseline.tasks) {
    const reasons = new Set<ProtectedTaskReason>();
    if (task.requiredCheckpointIds.length > 0) reasons.add("safety");
    if (task.demandId !== undefined) reasons.add("demand");
    if (reasons.size > 0) reasonsByTaskId.set(task.id, reasons);
  }

  const pendingDependencies = [...reasonsByTaskId.keys()];
  while (pendingDependencies.length > 0) {
    const taskId = pendingDependencies.pop();
    if (taskId === undefined) continue;
    for (const dependencyId of tasksById.get(taskId)?.dependsOnTaskIds ?? []) {
      const existing = reasonsByTaskId.get(dependencyId);
      if (existing) {
        existing.add("dependency");
        continue;
      }
      reasonsByTaskId.set(dependencyId, new Set(["dependency"]));
      pendingDependencies.push(dependencyId);
    }
  }
  return reasonsByTaskId;
}

function protectedTaskZoneRules(
  baseline: PlanSnapshot,
  world: WorldSnapshot,
): Readonly<{
  allowedZoneIdsByTaskId: ReadonlyMap<string, ReadonlySet<string>>;
  colocatedTaskIdsByTaskId: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const tasksById = new Map(baseline.tasks.map((task) => [task.id, task]));
  const reasonsByTaskId = protectedTaskReasons(baseline);
  const demandZoneIds = new Map<string, Set<string>>();
  for (const task of baseline.tasks) {
    if (task.demandId === undefined || task.zoneId === undefined) continue;
    const zoneIds = demandZoneIds.get(task.demandId) ?? new Set<string>();
    zoneIds.add(task.zoneId);
    demandZoneIds.set(task.demandId, zoneIds);
  }
  for (const demand of world.shift.demands) {
    const zoneIds = demandZoneIds.get(demand.id) ?? new Set<string>();
    zoneIds.add(demand.destinationZoneId);
    demandZoneIds.set(demand.id, zoneIds);
  }

  const allowedZoneIdsByTaskId = new Map<string, Set<string>>();
  for (const task of baseline.tasks) {
    if (!reasonsByTaskId.has(task.id) || task.zoneId === undefined) continue;
    allowedZoneIdsByTaskId.set(task.id, new Set([task.zoneId]));
  }
  for (const demandTask of baseline.tasks) {
    if (demandTask.demandId === undefined) continue;
    const demandZones = demandZoneIds.get(demandTask.demandId) ?? new Set<string>();
    const pending = [demandTask.id];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const taskId = pending.pop();
      if (taskId === undefined || visited.has(taskId)) continue;
      visited.add(taskId);
      const task = tasksById.get(taskId);
      if (!task || !reasonsByTaskId.has(taskId)) continue;
      if (task.requiredCheckpointIds.length === 0) {
        const allowed = allowedZoneIdsByTaskId.get(taskId) ?? new Set<string>();
        for (const zoneId of demandZones) allowed.add(zoneId);
        allowedZoneIdsByTaskId.set(taskId, allowed);
      }
      pending.push(...task.dependsOnTaskIds);
    }
  }

  for (const safetyTask of baseline.tasks) {
    if (safetyTask.requiredCheckpointIds.length === 0 || safetyTask.zoneId === undefined) continue;
    const pending = [...safetyTask.dependsOnTaskIds];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const taskId = pending.pop();
      if (taskId === undefined || visited.has(taskId)) continue;
      visited.add(taskId);
      const task = tasksById.get(taskId);
      if (!task || !reasonsByTaskId.has(taskId)) continue;
      const allowed = allowedZoneIdsByTaskId.get(taskId) ?? new Set<string>();
      allowed.add(safetyTask.zoneId);
      allowedZoneIdsByTaskId.set(taskId, allowed);
      pending.push(...task.dependsOnTaskIds);
    }
  }

  for (const task of baseline.tasks) {
    if (task.requiredCheckpointIds.length === 0 || task.zoneId === undefined) continue;
    allowedZoneIdsByTaskId.set(task.id, new Set([task.zoneId]));
  }

  const colocatedTaskIdsByTaskId = new Map<string, Set<string>>();
  for (const task of baseline.tasks) {
    if (
      !reasonsByTaskId.has(task.id) ||
      task.zoneId === undefined ||
      task.requiredCheckpointIds.length > 0
    ) {
      continue;
    }
    for (const dependencyId of task.dependsOnTaskIds) {
      const dependency = tasksById.get(dependencyId);
      if (
        !dependency ||
        dependency.requiredCheckpointIds.length > 0 ||
        dependency.zoneId !== task.zoneId
      ) {
        continue;
      }
      const colocated = colocatedTaskIdsByTaskId.get(task.id) ?? new Set<string>();
      colocated.add(dependencyId);
      colocatedTaskIdsByTaskId.set(task.id, colocated);
    }
  }

  return { allowedZoneIdsByTaskId, colocatedTaskIdsByTaskId };
}

export function describeProtectedTaskObligations(
  baseline: PlanSnapshot,
  world: WorldSnapshot,
): readonly ProtectedTaskObligation[] {
  const reasonsByTaskId = protectedTaskReasons(baseline);
  const { allowedZoneIdsByTaskId, colocatedTaskIdsByTaskId } = protectedTaskZoneRules(
    baseline,
    world,
  );
  const assetKindsById = new Map(world.shift.assets.map((asset) => [asset.id, asset.kind]));
  return baseline.tasks.flatMap((task) => {
    const reasons = reasonsByTaskId.get(task.id);
    if (!reasons) return [];
    const minimumDurationMinutes = (Date.parse(task.endAt) - Date.parse(task.startAt)) / 60_000;
    const requiredAssetKinds = task.assetIds.flatMap((assetId) => {
      const kind = assetKindsById.get(assetId);
      return kind === undefined ? [] : [kind];
    });
    return [
      {
        taskId: task.id,
        baselineTitle: task.title,
        reasons: [...reasons].sort(),
        minimumDurationMinutes,
        ...(task.quantity === undefined ? {} : { minimumQuantity: task.quantity }),
        allowedZoneIds: [...(allowedZoneIdsByTaskId.get(task.id) ?? [])].sort(),
        colocatedWithTaskIds: [...(colocatedTaskIdsByTaskId.get(task.id) ?? [])].sort(),
        requiredAssetKinds,
        requiredSkills: task.requiredSkills,
        requiredCheckpointIds: task.requiredCheckpointIds,
        dependsOnTaskIds: task.dependsOnTaskIds,
        requiresZone: task.zoneId !== undefined,
        requiresAssignee: task.assigneeIds.length > 0,
      },
    ];
  });
}

/**
 * The initial server-authored plan is the authority for obligations an agent may
 * not erase or redefine. Operators can still revise scheduling, assignment, and
 * routing detail, but every subsequent plan must retain the safety semantics and
 * demand-fulfillment floor encoded by the server-authored baseline.
 */
export function findProtectedPlanObligationViolations(
  baseline: PlanSnapshot,
  candidate: PlanSnapshot,
  world: WorldSnapshot,
): readonly ProtectedPlanObligationViolation[] {
  const violations: ProtectedPlanObligationViolation[] = [];
  const assumptionsById = new Map(
    candidate.assumptions.map((assumption) => [assumption.id, assumption]),
  );
  const tasksById = new Map(candidate.tasks.map((task) => [task.id, task]));
  const assetKindsById = new Map(world.shift.assets.map((asset) => [asset.id, asset.kind]));
  const protectedTaskIds = new Set(protectedTaskReasons(baseline).keys());
  const { allowedZoneIdsByTaskId, colocatedTaskIdsByTaskId } = protectedTaskZoneRules(
    baseline,
    world,
  );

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
    const protectsSafety = required.requiredCheckpointIds.length > 0;
    const protectsDemand = required.demandId !== undefined;
    if (!protectedTaskIds.has(required.id)) continue;
    const candidateTask = tasksById.get(required.id);
    if (!candidateTask) {
      violations.push({ kind: "task", taskId: required.id, issue: "missing" });
      continue;
    }

    if (protectsSafety && candidateTask.zoneId !== required.zoneId) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "zone_id",
      });
    }

    if (candidateTask.title !== required.title) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "title",
      });
    }

    if (protectsDemand && candidateTask.demandId !== required.demandId) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "demand_id",
      });
    }

    if (!protectsSafety && required.zoneId !== undefined && candidateTask.zoneId === undefined) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "zone_assignment",
      });
    }

    const allowedZoneIds = [...(allowedZoneIdsByTaskId.get(required.id) ?? [])].sort();
    if (
      !protectsSafety &&
      candidateTask.zoneId !== undefined &&
      allowedZoneIds.length > 0 &&
      !allowedZoneIds.includes(candidateTask.zoneId)
    ) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "allowed_zone",
        allowedZoneIds,
        actualZoneId: candidateTask.zoneId,
      });
    }

    if (required.assigneeIds.length > 0 && candidateTask.assigneeIds.length === 0) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "assignee",
      });
    }

    const minimumDurationMinutes =
      (Date.parse(required.endAt) - Date.parse(required.startAt)) / 60_000;
    const actualDurationMinutes =
      (Date.parse(candidateTask.endAt) - Date.parse(candidateTask.startAt)) / 60_000;
    if (actualDurationMinutes < minimumDurationMinutes) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "minimum_duration",
        minimumDurationMinutes,
        actualDurationMinutes,
      });
    }

    if (
      protectsDemand &&
      required.quantity !== undefined &&
      (candidateTask.quantity ?? 0) < required.quantity
    ) {
      violations.push({
        kind: "task",
        taskId: required.id,
        issue: "modified",
        field: "minimum_quantity",
        minimumQuantity: required.quantity,
        actualQuantity: candidateTask.quantity ?? 0,
      });
    }

    for (const [relationship, requiredValues, candidateValues] of [
      ["asset", protectsSafety ? required.assetIds : [], candidateTask.assetIds],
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

    for (const colocatedTaskId of colocatedTaskIdsByTaskId.get(required.id) ?? []) {
      const colocatedTask = tasksById.get(colocatedTaskId);
      if (!colocatedTask || candidateTask.zoneId === colocatedTask.zoneId) continue;
      violations.push({
        kind: "task_relationship",
        taskId: required.id,
        relationship: "zone_colocation",
        requiredValue: colocatedTaskId,
        issue: "relationship_missing",
      });
    }

    if (!protectsSafety) {
      const requiredAssetKinds = required.assetIds.flatMap((assetId) => {
        const kind = assetKindsById.get(assetId);
        return kind === undefined ? [] : [kind];
      });
      const candidateAssetKinds = candidateTask.assetIds.flatMap((assetId) => {
        const kind = assetKindsById.get(assetId);
        return kind === undefined ? [] : [kind];
      });
      for (const requiredValue of new Set(requiredAssetKinds)) {
        const minimumCount = requiredAssetKinds.filter((kind) => kind === requiredValue).length;
        const actualCount = candidateAssetKinds.filter((kind) => kind === requiredValue).length;
        if (actualCount >= minimumCount) continue;
        violations.push({
          kind: "task_relationship",
          taskId: required.id,
          relationship: "asset_kind",
          requiredValue,
          issue: "relationship_missing",
        });
      }
    }
  }

  return violations;
}
