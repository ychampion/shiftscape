import { PlanSnapshotSchema } from "../src/domain/schemas.js";
import type { Assumption, Checkpoint, PlanSnapshot, PlanTask } from "../src/domain/schemas.js";
import type {
  PlanAssumptionInput,
  PlanCheckpointInput,
  PlanProposalInput,
  PlanTaskInput,
  RevisePlanBody,
  RunSimulationBody,
} from "./room-schemas.js";

function mapTask(task: PlanTaskInput): PlanTask {
  return {
    id: task.task_id,
    title: task.title,
    startAt: task.start_at,
    endAt: task.end_at,
    ...(task.zone_id === undefined ? {} : { zoneId: task.zone_id }),
    assigneeIds: task.assignee_ids,
    assetIds: task.asset_ids,
    requiredSkills: task.required_skills,
    requiredCheckpointIds: task.required_checkpoint_ids,
    dependsOnTaskIds: task.depends_on_task_ids,
    ...(task.demand_id === undefined ? {} : { demandId: task.demand_id }),
    ...(task.quantity === undefined ? {} : { quantity: task.quantity }),
  };
}

function mapAssumption(assumption: PlanAssumptionInput, current?: Assumption): Assumption {
  if (current && current.text === assumption.text && current.critical === assumption.critical) {
    return current;
  }

  return {
    id: assumption.assumption_id,
    text: assumption.text,
    critical: assumption.critical,
    status: "unverified",
    evidence: [],
  };
}

function mapCheckpoint(checkpoint: PlanCheckpointInput, current?: Checkpoint): Checkpoint {
  if (current && current.label === checkpoint.label) return current;

  return {
    id: checkpoint.checkpoint_id,
    label: checkpoint.label,
    status: "pending",
  };
}

export function mapPlanProposal(proposal: PlanProposalInput, current?: PlanSnapshot): PlanSnapshot {
  const currentAssumptions = new Map(
    current?.assumptions.map((assumption) => [assumption.id, assumption]),
  );
  const currentCheckpoints = new Map(
    current?.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]),
  );

  return PlanSnapshotSchema.parse({
    id: proposal.plan_id,
    title: proposal.title,
    objective: proposal.objective,
    tasks: proposal.tasks.map(mapTask),
    assumptions: proposal.assumptions.map((assumption) =>
      mapAssumption(assumption, currentAssumptions.get(assumption.assumption_id)),
    ),
    checkpoints: proposal.checkpoints.map((checkpoint) =>
      mapCheckpoint(checkpoint, currentCheckpoints.get(checkpoint.checkpoint_id)),
    ),
  });
}

function upsertById<T extends { readonly id: string }>(items: readonly T[], item: T): readonly T[] {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index < 0) return [...items, item];
  return items.map((candidate, candidateIndex) => (candidateIndex === index ? item : candidate));
}

export function applyPlanChanges(
  current: PlanSnapshot,
  changes: RevisePlanBody["changes"],
): PlanSnapshot {
  let tasks = [...current.tasks];
  let assumptions = [...current.assumptions];
  let checkpoints = [...current.checkpoints];

  for (const change of changes) {
    switch (change.kind) {
      case "upsert_task":
        tasks = [...upsertById(tasks, mapTask(change.task))];
        break;
      case "remove_task":
        tasks = tasks.filter((task) => task.id !== change.task_id);
        break;
      case "upsert_assumption": {
        const existing = assumptions.find(
          (assumption) => assumption.id === change.assumption.assumption_id,
        );
        assumptions = [...upsertById(assumptions, mapAssumption(change.assumption, existing))];
        break;
      }
      case "remove_assumption":
        assumptions = assumptions.filter((assumption) => assumption.id !== change.assumption_id);
        break;
      case "upsert_checkpoint": {
        const existing = checkpoints.find(
          (checkpoint) => checkpoint.id === change.checkpoint.checkpoint_id,
        );
        checkpoints = [...upsertById(checkpoints, mapCheckpoint(change.checkpoint, existing))];
        break;
      }
      case "remove_checkpoint":
        checkpoints = checkpoints.filter((checkpoint) => checkpoint.id !== change.checkpoint_id);
        break;
    }
  }

  return PlanSnapshotSchema.parse({ ...current, tasks, assumptions, checkpoints });
}

export function mapSimulationScenario(body: RunSimulationBody) {
  return {
    id: body.scenario.scenario_id,
    name: body.scenario.name,
    disruptions: body.scenario.disruptions.map((disruption) =>
      disruption.type === "task_delay"
        ? {
            type: "task_delay" as const,
            taskId: disruption.task_id,
            delayMinutes: disruption.delay_minutes,
          }
        : {
            type: "zone_closure" as const,
            zoneId: disruption.zone_id,
            atMinute: disruption.at_minute,
          },
    ),
  };
}
