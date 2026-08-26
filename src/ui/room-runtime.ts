import type {
  RoomContext,
  ShiftPlanSnapshot,
  ShiftPlanTask,
  ShiftSimulationDisruption,
} from "../api/contracts";
import type {
  PlanProposalInput,
  ProposeShiftPlanInput,
  RunShiftSimulationInput,
} from "../webmcp/contracts";

const roomPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const roomStorageKey = "shiftscape.capability-room";

export function isValidRoomId(value: string | null): value is string {
  return value !== null && roomPattern.test(value);
}

export function resolveCapabilityRoom(location: Location, storage: Storage): string {
  const requested = new URLSearchParams(location.search).get("room");
  const stored = storage.getItem(roomStorageKey);
  const generated = `room-${crypto.randomUUID()}`;
  const roomId = isValidRoomId(requested) ? requested : isValidRoomId(stored) ? stored : generated;

  storage.setItem(roomStorageKey, roomId);
  if (requested !== roomId) {
    const url = new URL(location.href);
    url.searchParams.set("room", roomId);
    history.replaceState(null, "", url);
  }
  return roomId;
}

export function createOperationId(action: string): string {
  return `ui-${action}-${crypto.randomUUID()}`;
}

function mapTask(task: ShiftPlanTask) {
  return {
    task_id: task.id,
    title: task.title,
    start_at: task.start_at,
    end_at: task.end_at,
    ...(task.zone_id === undefined ? {} : { zone_id: task.zone_id }),
    assignee_ids: task.assignee_ids,
    asset_ids: task.asset_ids,
    required_skills: task.required_skills,
    required_checkpoint_ids: task.required_checkpoint_ids,
    depends_on_task_ids: task.depends_on_task_ids,
    ...(task.demand_id === undefined ? {} : { demand_id: task.demand_id }),
    ...(task.quantity === undefined ? {} : { quantity: task.quantity }),
  };
}

export function mapPlanProposal(plan: ShiftPlanSnapshot): PlanProposalInput {
  return {
    plan_id: plan.id,
    title: plan.title,
    objective: plan.objective,
    tasks: plan.tasks.map(mapTask),
    assumptions: plan.assumptions.map((assumption) => ({
      assumption_id: assumption.id,
      text: assumption.text,
      critical: assumption.critical,
    })),
    checkpoints: plan.checkpoints.map((checkpoint) => ({
      checkpoint_id: checkpoint.id,
      label: checkpoint.label,
    })),
  };
}

function replaceTask(
  plan: PlanProposalInput,
  taskId: string,
  update: (task: PlanProposalInput["tasks"][number]) => PlanProposalInput["tasks"][number],
): PlanProposalInput {
  return {
    ...plan,
    tasks: plan.tasks.map((task) => (task.task_id === taskId ? update(task) : task)),
  };
}

export function resolveInitialBlocker(context: RoomContext): ProposeShiftPlanInput {
  if (!context.plan) throw new Error("The current plan is unavailable.");
  const plan = replaceTask(mapPlanProposal(context.plan.snapshot), "stage-dock-3", (task) => ({
    ...task,
    asset_ids: ["forklift-9"],
  }));

  return {
    operation_id: createOperationId("replace-forklift"),
    expected_world_revision: context.world_revision,
    expected_plan_revision: context.plan_revision,
    plan,
    reason: "Dana Cole reassigned the overlapping Dock 3 staging task to Forklift 9.",
  };
}

export function reconcileDockClosure(context: RoomContext): ProposeShiftPlanInput {
  if (!context.plan) throw new Error("The current plan is unavailable.");
  let plan = mapPlanProposal(context.plan.snapshot);
  plan = replaceTask(plan, "stage-dock-3", (task) => ({
    ...task,
    title: "Stage second outbound wave at Dock 5 overflow lane",
    zone_id: "dock-5",
    asset_ids: ["forklift-9"],
  }));
  plan = replaceTask(plan, "dispatch-dock-3", (task) => ({
    ...task,
    title: "Dispatch rerouted 16 pallets from Dock 5 overflow lane",
    zone_id: "dock-5",
  }));

  return {
    operation_id: createOperationId("reconcile-dock-closure"),
    expected_world_revision: context.world_revision,
    expected_plan_revision: context.plan_revision,
    plan,
    reason: "Dana Cole reconciled the Dock 3 closure by routing its 16-pallet wave through Dock 5.",
  };
}

function mapDisruption(disruption: ShiftSimulationDisruption) {
  return disruption.type === "task_delay"
    ? {
        type: disruption.type,
        task_id: disruption.task_id,
        delay_minutes: disruption.delay_minutes,
      }
    : {
        type: disruption.type,
        zone_id: disruption.zone_id,
        at_minute: disruption.at_minute,
      };
}

export function requiredBaseline(context: RoomContext): RunShiftSimulationInput {
  return {
    operation_id: createOperationId("required-baseline"),
    expected_world_revision: context.world_revision,
    expected_plan_revision: context.plan_revision,
    scenario: {
      scenario_id: context.rehearsal_policy.scenario.id,
      name: context.rehearsal_policy.scenario.name,
      disruptions: context.rehearsal_policy.scenario.disruptions.map(mapDisruption),
    },
    seed: context.rehearsal_policy.seed,
  };
}

export function formatShiftTime(value: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(value));
}

export function formatClockTime(value: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(value));
}
