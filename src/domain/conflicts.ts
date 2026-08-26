import { deepFreeze, stableHash32 } from "./immutability.js";
import type { Conflict, ConflictCode, PlanRevision, PlanTask, WorldRevision } from "./schemas.js";

function overlaps(left: PlanTask, right: PlanTask): boolean {
  return (
    Date.parse(left.startAt) < Date.parse(right.endAt) &&
    Date.parse(right.startAt) < Date.parse(left.endAt)
  );
}

function coversTask(
  availability: readonly { readonly startAt: string; readonly endAt: string }[],
  task: PlanTask,
): boolean {
  const start = Date.parse(task.startAt);
  const end = Date.parse(task.endAt);

  return availability.some(
    (window) => Date.parse(window.startAt) <= start && Date.parse(window.endAt) >= end,
  );
}

function conflict(
  code: ConflictCode,
  message: string,
  taskIds: readonly string[],
  resourceIds: readonly string[],
): Conflict {
  const allTaskIds = [...new Set(taskIds)].sort();
  const allResourceIds = [...new Set(resourceIds)].sort();
  const hash = stableHash32({ code, taskIds: allTaskIds, resourceIds: allResourceIds })
    .toString(16)
    .padStart(8, "0");

  return deepFreeze({
    id: `conflict-${code}-${hash}`,
    code,
    severity: "blocking" as const,
    message,
    taskIds: allTaskIds.slice(0, 40),
    resourceIds: allResourceIds.slice(0, 40),
  });
}

function addReferenceAndAvailabilityConflicts(
  found: Map<string, Conflict>,
  world: WorldRevision,
  task: PlanTask,
): void {
  const people = new Map(world.snapshot.shift.people.map((person) => [person.id, person]));
  const assets = new Map(world.snapshot.shift.assets.map((asset) => [asset.id, asset]));
  const zones = new Map(world.snapshot.shift.zones.map((zone) => [zone.id, zone]));
  const demands = new Map(world.snapshot.shift.demands.map((demand) => [demand.id, demand]));

  for (const personId of new Set(task.assigneeIds)) {
    const person = people.get(personId);
    if (!person) {
      const item = conflict(
        "invalid_reference",
        `Task "${task.title}" references unknown person ${personId}.`,
        [task.id],
        [personId],
      );
      found.set(item.id, item);
    } else if (!coversTask(person.availability, task)) {
      const item = conflict(
        "person_unavailable",
        `${person.name} is not available for the full duration of "${task.title}".`,
        [task.id],
        [personId],
      );
      found.set(item.id, item);
    }
  }

  for (const assetId of new Set(task.assetIds)) {
    const asset = assets.get(assetId);
    if (!asset) {
      const item = conflict(
        "invalid_reference",
        `Task "${task.title}" references unknown asset ${assetId}.`,
        [task.id],
        [assetId],
      );
      found.set(item.id, item);
    } else if (!coversTask(asset.availability, task)) {
      const item = conflict(
        "asset_unavailable",
        `${asset.name} is not available for the full duration of "${task.title}".`,
        [task.id],
        [assetId],
      );
      found.set(item.id, item);
    }
  }

  if (task.zoneId) {
    const zone = zones.get(task.zoneId);
    if (!zone) {
      const item = conflict(
        "invalid_reference",
        `Task "${task.title}" references unknown zone ${task.zoneId}.`,
        [task.id],
        [task.zoneId],
      );
      found.set(item.id, item);
    } else {
      if (zone.closed) {
        const item = conflict(
          "closed_zone",
          `${zone.name} is closed during "${task.title}".`,
          [task.id],
          [zone.id],
        );
        found.set(item.id, item);
      }
      if (!zone.reachable) {
        const item = conflict(
          "unreachable_zone",
          `${zone.name} is unreachable during "${task.title}".`,
          [task.id],
          [zone.id],
        );
        found.set(item.id, item);
      }
    }
  }

  if (task.demandId && !demands.has(task.demandId)) {
    const item = conflict(
      "invalid_reference",
      `Task "${task.title}" references unknown demand ${task.demandId}.`,
      [task.id],
      [task.demandId],
    );
    found.set(item.id, item);
  }
}

function addResourceBookingConflicts(
  found: Map<string, Conflict>,
  world: WorldRevision,
  tasks: readonly PlanTask[],
): void {
  const people = new Map(world.snapshot.shift.people.map((person) => [person.id, person.name]));
  const assets = new Map(world.snapshot.shift.assets.map((asset) => [asset.id, asset.name]));
  for (const task of tasks) {
    for (const personId of new Set(task.assigneeIds)) {
      if (task.assigneeIds.filter((candidate) => candidate === personId).length > 1) {
        const item = conflict(
          "duplicate_person_booking",
          `${people.get(personId) ?? personId} is listed more than once on "${task.title}".`,
          [task.id],
          [personId],
        );
        found.set(item.id, item);
      }
    }
    for (const assetId of new Set(task.assetIds)) {
      if (task.assetIds.filter((candidate) => candidate === assetId).length > 1) {
        const item = conflict(
          "duplicate_asset_booking",
          `${assets.get(assetId) ?? assetId} is listed more than once on "${task.title}".`,
          [task.id],
          [assetId],
        );
        found.set(item.id, item);
      }
    }
  }

  for (let leftIndex = 0; leftIndex < tasks.length; leftIndex += 1) {
    const left = tasks[leftIndex];
    if (!left) continue;

    for (let rightIndex = leftIndex + 1; rightIndex < tasks.length; rightIndex += 1) {
      const right = tasks[rightIndex];
      if (!right || !overlaps(left, right)) continue;

      for (const personId of new Set(
        left.assigneeIds.filter((id) => right.assigneeIds.includes(id)),
      )) {
        const item = conflict(
          "duplicate_person_booking",
          `${people.get(personId) ?? personId} is double-booked on overlapping tasks "${left.title}" and "${right.title}".`,
          [left.id, right.id],
          [personId],
        );
        found.set(item.id, item);
      }

      for (const assetId of new Set(left.assetIds.filter((id) => right.assetIds.includes(id)))) {
        const item = conflict(
          "duplicate_asset_booking",
          `${assets.get(assetId) ?? assetId} is double-booked on overlapping tasks "${left.title}" and "${right.title}".`,
          [left.id, right.id],
          [assetId],
        );
        found.set(item.id, item);
      }
    }
  }
}

function addZoneCapacityConflicts(
  found: Map<string, Conflict>,
  world: WorldRevision,
  tasks: readonly PlanTask[],
): void {
  for (const zone of world.snapshot.shift.zones) {
    const zoneTasks = tasks.filter((task) => task.zoneId === zone.id);
    const moments = [...new Set(zoneTasks.map((task) => Date.parse(task.startAt)))].sort(
      (left, right) => left - right,
    );
    for (const moment of moments) {
      const concurrent = zoneTasks.filter(
        (candidate) =>
          Date.parse(candidate.startAt) <= moment && Date.parse(candidate.endAt) > moment,
      );
      const people = new Set(concurrent.flatMap((candidate) => candidate.assigneeIds));
      if (people.size > zone.capacity) {
        const item = conflict(
          "zone_capacity_exceeded",
          `${zone.name} capacity is ${zone.capacity}, but ${people.size} people are scheduled concurrently.`,
          concurrent.map((candidate) => candidate.id),
          [zone.id],
        );
        found.set(item.id, item);
      }
    }
  }
}

function addDependencyAndRequirementConflicts(
  found: Map<string, Conflict>,
  world: WorldRevision,
  plan: PlanRevision,
): void {
  const tasks = new Map(plan.snapshot.tasks.map((task) => [task.id, task]));
  const people = new Map(world.snapshot.shift.people.map((person) => [person.id, person]));
  const checkpoints = new Map(
    plan.snapshot.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]),
  );
  const demands = new Map(world.snapshot.shift.demands.map((demand) => [demand.id, demand]));

  for (const task of plan.snapshot.tasks) {
    for (const dependencyId of task.dependsOnTaskIds) {
      const dependency = tasks.get(dependencyId);
      if (!dependency) {
        const item = conflict(
          "invalid_reference",
          `Task "${task.title}" references unknown dependency ${dependencyId}.`,
          [task.id],
          [dependencyId],
        );
        found.set(item.id, item);
      } else if (Date.parse(dependency.endAt) > Date.parse(task.startAt)) {
        const item = conflict(
          "dependency_timing",
          `"${task.title}" starts before dependency "${dependency.title}" finishes.`,
          [dependency.id, task.id],
          [],
        );
        found.set(item.id, item);
      }
    }

    const assignedSkills = new Set(
      task.assigneeIds.flatMap((personId) => people.get(personId)?.skills ?? []),
    );
    for (const skill of new Set(task.requiredSkills)) {
      if (!assignedSkills.has(skill)) {
        const item = conflict(
          "missing_required_skill",
          `Task "${task.title}" has no assigned person with required skill "${skill}".`,
          [task.id],
          [skill],
        );
        found.set(item.id, item);
      }
    }

    for (const checkpointId of new Set(task.requiredCheckpointIds)) {
      const checkpoint = checkpoints.get(checkpointId);
      if (!checkpoint || checkpoint.status !== "completed") {
        const item = conflict(
          "missing_required_checkpoint",
          `Task "${task.title}" requires completed checkpoint ${checkpointId}.`,
          [task.id],
          [checkpointId],
        );
        found.set(item.id, item);
      }
    }

    if (task.demandId) {
      const demand = demands.get(task.demandId);
      if (demand && Date.parse(task.endAt) > Date.parse(demand.deadline)) {
        const item = conflict(
          "deadline_breach",
          `Task "${task.title}" finishes after the ${demand.deadline} deadline.`,
          [task.id],
          [demand.id],
        );
        found.set(item.id, item);
      }
    }
  }
}

function addDemandAllocationConflicts(
  found: Map<string, Conflict>,
  world: WorldRevision,
  tasks: readonly PlanTask[],
): void {
  for (const demand of world.snapshot.shift.demands) {
    const allocations = tasks.filter((task) => task.demandId === demand.id);
    const allocatedQuantity = allocations.reduce((total, task) => total + (task.quantity ?? 0), 0);
    if (allocatedQuantity < demand.quantity) {
      const item = conflict(
        "demand_under_allocated",
        `Demand "${demand.description}" allocates ${allocatedQuantity} of ${demand.quantity} required units.`,
        allocations.map((task) => task.id),
        [demand.id],
      );
      found.set(item.id, item);
    } else if (allocatedQuantity > demand.quantity) {
      const item = conflict(
        "demand_over_allocated",
        `Demand "${demand.description}" allocates ${allocatedQuantity} units, exceeding the required ${demand.quantity}.`,
        allocations.map((task) => task.id),
        [demand.id],
      );
      found.set(item.id, item);
    }
  }
}

export function detectConflicts(world: WorldRevision, plan: PlanRevision): readonly Conflict[] {
  const found = new Map<string, Conflict>();
  const tasks = plan.snapshot.tasks;

  for (const task of tasks) {
    addReferenceAndAvailabilityConflicts(found, world, task);
  }
  addResourceBookingConflicts(found, world, tasks);
  addZoneCapacityConflicts(found, world, tasks);
  addDependencyAndRequirementConflicts(found, world, plan);
  addDemandAllocationConflicts(found, world, tasks);

  for (const assumption of plan.snapshot.assumptions) {
    if (assumption.critical && assumption.status === "unverified") {
      const item = conflict(
        "unverified_critical_assumption",
        `Critical assumption is not human-verified: ${assumption.text}`,
        [],
        [assumption.id],
      );
      found.set(item.id, item);
    }
  }

  return deepFreeze([...found.values()].sort((left, right) => left.id.localeCompare(right.id)));
}
