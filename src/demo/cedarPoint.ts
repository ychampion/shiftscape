import { ShiftEngine } from "../domain/engine.js";
import { deepFreeze } from "../domain/immutability.js";
import { PlanSnapshotSchema, WorldSnapshotSchema } from "../domain/schemas.js";
import type {
  Actor,
  AuthorityPolicy,
  PlanSnapshot,
  RehearsalPolicy,
  WorldEvent,
  WorldSnapshot,
} from "../domain/schemas.js";

const shiftWindow = [
  {
    startAt: "2026-09-15T22:00:00-04:00",
    endAt: "2026-09-16T06:00:00-04:00",
  },
];

export const cedarPointSupervisor = {
  id: "human-dana-cole",
  name: "Dana Cole",
  kind: "human" as const,
};

export const cedarPointPlanningAgent = {
  id: "agent-shift-planner",
  name: "Shift Planner Agent",
  kind: "agent" as const,
};

export const cedarPointSystemActor = {
  id: "system-cedar-point-fixture",
  name: "Cedar Point condition feed",
  kind: "system" as const,
};

export const cedarPointAuthorityPolicy: AuthorityPolicy = deepFreeze({
  id: "cedar-point-room-authority",
  version: 1,
  actors: [cedarPointPlanningAgent, cedarPointSupervisor, cedarPointSystemActor],
});

export const cedarPointRehearsalPolicy: RehearsalPolicy = deepFreeze({
  id: "cedar-point-baseline-policy",
  version: 1,
  scenario: {
    id: "cedar-point-baseline",
    name: "Cedar Point no-disruption baseline",
    disruptions: [],
  },
  seed: 2_026_091_5,
});

export const cedarPointWorld: WorldSnapshot = deepFreeze(
  WorldSnapshotSchema.parse({
    shift: {
      id: "cedar-point-night-2026-09-15",
      name: "Cedar Point Distribution night shift",
      siteName: "Cedar Point Distribution",
      timezone: "America/New_York",
      startAt: "2026-09-15T22:00:00-04:00",
      endAt: "2026-09-16T06:00:00-04:00",
      people: [
        {
          id: "staff-01",
          name: "Maya Chen",
          skills: ["shift-lead", "forklift"],
          availability: shiftWindow,
        },
        {
          id: "staff-02",
          name: "Luis Ortega",
          skills: ["forklift", "outbound-staging"],
          availability: shiftWindow,
        },
        {
          id: "staff-03",
          name: "Priya Singh",
          skills: ["forklift", "outbound-staging"],
          availability: shiftWindow,
        },
        {
          id: "staff-04",
          name: "Morgan Tate",
          skills: ["maintenance-electrical", "lockout-tagout"],
          availability: [
            {
              startAt: "2026-09-15T23:00:00-04:00",
              endAt: "2026-09-16T01:00:00-04:00",
            },
          ],
        },
        {
          id: "staff-05",
          name: "Avery Brooks",
          skills: ["forklift", "outbound-staging"],
          availability: shiftWindow,
        },
        {
          id: "staff-06",
          name: "Jordan Kim",
          skills: ["sorter-operator"],
          availability: shiftWindow,
        },
        {
          id: "staff-07",
          name: "Sam Rivera",
          skills: ["dock-loader"],
          availability: shiftWindow,
        },
        {
          id: "staff-08",
          name: "Casey Okafor",
          skills: ["dock-loader"],
          availability: shiftWindow,
        },
        {
          id: "staff-09",
          name: "Taylor Nguyen",
          skills: ["inventory-control"],
          availability: shiftWindow,
        },
        {
          id: "staff-10",
          name: "Riley Patel",
          skills: ["dock-loader"],
          availability: shiftWindow,
        },
        {
          id: "staff-11",
          name: "Jamie Wilson",
          skills: ["quality-check"],
          availability: shiftWindow,
        },
        {
          id: "staff-12",
          name: "Drew Martin",
          skills: ["yard-coordination"],
          availability: shiftWindow,
        },
      ],
      assets: [
        {
          id: "forklift-7",
          name: "Forklift 7",
          kind: "forklift",
          availability: shiftWindow,
        },
        {
          id: "forklift-9",
          name: "Forklift 9",
          kind: "forklift",
          availability: shiftWindow,
        },
        {
          id: "sorter-b17",
          name: "Sorter belt B-17",
          kind: "sorter-belt",
          availability: shiftWindow,
        },
      ],
      zones: [
        { id: "dock-2", name: "Dock 2", capacity: 8, closed: false, reachable: true },
        { id: "dock-3", name: "Dock 3", capacity: 8, closed: false, reachable: true },
        { id: "dock-5", name: "Dock 5", capacity: 10, closed: false, reachable: true },
        { id: "sorter-bay", name: "Sorter bay", capacity: 6, closed: false, reachable: true },
      ],
      demands: [
        {
          id: "outbound-48",
          description: "Dispatch 48 outbound pallets through Docks 2, 3, and 5 by 02:00",
          quantity: 48,
          destinationZoneId: "dock-5",
          deadline: "2026-09-16T02:00:00-04:00",
        },
      ],
    },
    operationalNotes: [
      "Replace sorter belt B-17 during the night shift maintenance window.",
      "Maintenance technician Morgan Tate is available from 23:00 to 01:00.",
    ],
  }),
);

export const cedarPointInitialPlan: PlanSnapshot = deepFreeze(
  PlanSnapshotSchema.parse({
    id: "cedar-point-plan",
    title: "B-17 replacement and 48-pallet outbound plan",
    objective:
      "Replace sorter belt B-17 within the technician window and dispatch all 48 outbound pallets before the 02:00 cutoff.",
    tasks: [
      {
        id: "stage-dock-2",
        title: "Stage outbound wave 1",
        startAt: "2026-09-15T22:20:00-04:00",
        endAt: "2026-09-15T23:00:00-04:00",
        zoneId: "dock-2",
        assigneeIds: ["staff-02"],
        assetIds: ["forklift-7"],
        requiredSkills: ["forklift"],
        requiredCheckpointIds: [],
        dependsOnTaskIds: [],
      },
      {
        id: "stage-dock-3",
        title: "Stage outbound wave 2",
        startAt: "2026-09-15T22:40:00-04:00",
        endAt: "2026-09-15T23:20:00-04:00",
        zoneId: "dock-3",
        assigneeIds: ["staff-03"],
        assetIds: ["forklift-7"],
        requiredSkills: ["forklift"],
        requiredCheckpointIds: [],
        dependsOnTaskIds: [],
      },
      {
        id: "lockout-b17",
        title: "Lock out and isolate sorter belt B-17",
        startAt: "2026-09-15T23:00:00-04:00",
        endAt: "2026-09-15T23:15:00-04:00",
        zoneId: "sorter-bay",
        assigneeIds: ["staff-04"],
        assetIds: ["sorter-b17"],
        requiredSkills: ["lockout-tagout"],
        requiredCheckpointIds: ["maintenance-safety-brief"],
        dependsOnTaskIds: [],
      },
      {
        id: "replace-b17",
        title: "Replace sorter belt B-17",
        startAt: "2026-09-15T23:15:00-04:00",
        endAt: "2026-09-16T00:35:00-04:00",
        zoneId: "sorter-bay",
        assigneeIds: ["staff-04"],
        assetIds: ["sorter-b17"],
        requiredSkills: ["maintenance-electrical"],
        requiredCheckpointIds: ["maintenance-safety-brief"],
        dependsOnTaskIds: ["lockout-b17"],
      },
      {
        id: "validate-b17",
        title: "Validate belt alignment and release B-17",
        startAt: "2026-09-16T00:35:00-04:00",
        endAt: "2026-09-16T00:55:00-04:00",
        zoneId: "sorter-bay",
        assigneeIds: ["staff-04"],
        assetIds: ["sorter-b17"],
        requiredSkills: ["maintenance-electrical"],
        requiredCheckpointIds: ["maintenance-safety-brief"],
        dependsOnTaskIds: ["replace-b17"],
      },
      {
        id: "dispatch-dock-2",
        title: "Dispatch outbound wave 1",
        startAt: "2026-09-16T01:05:00-04:00",
        endAt: "2026-09-16T01:30:00-04:00",
        zoneId: "dock-2",
        assigneeIds: ["staff-02"],
        assetIds: ["forklift-7"],
        requiredSkills: ["forklift"],
        requiredCheckpointIds: [],
        dependsOnTaskIds: ["stage-dock-2"],
        demandId: "outbound-48",
        quantity: 16,
      },
      {
        id: "dispatch-dock-3",
        title: "Dispatch outbound wave 2",
        startAt: "2026-09-16T01:05:00-04:00",
        endAt: "2026-09-16T01:30:00-04:00",
        zoneId: "dock-3",
        assigneeIds: ["staff-03"],
        assetIds: ["forklift-9"],
        requiredSkills: ["forklift"],
        requiredCheckpointIds: [],
        dependsOnTaskIds: ["stage-dock-3"],
        demandId: "outbound-48",
        quantity: 16,
      },
      {
        id: "dispatch-dock-5",
        title: "Dispatch outbound wave 3",
        startAt: "2026-09-16T01:30:00-04:00",
        endAt: "2026-09-16T01:55:00-04:00",
        zoneId: "dock-5",
        assigneeIds: ["staff-05"],
        assetIds: ["forklift-7"],
        requiredSkills: ["forklift"],
        requiredCheckpointIds: [],
        dependsOnTaskIds: ["dispatch-dock-2"],
        demandId: "outbound-48",
        quantity: 16,
      },
    ],
    assumptions: [
      {
        id: "replacement-kit-on-site",
        text: "The correct B-17 replacement belt and splice kit are staged in the maintenance cage.",
        critical: true,
        status: "unverified",
        evidence: [],
      },
    ],
    checkpoints: [
      {
        id: "maintenance-safety-brief",
        label: "B-17 lockout/tagout safety brief",
        status: "completed",
        completedAt: "2026-09-15T21:50:00-04:00",
        completedBy: cedarPointSupervisor,
        evidence: "Dana reviewed the B-17 isolation points with the maintenance technician.",
      },
    ],
  }),
);

export const cedarPointDock3Closure: WorldEvent = {
  type: "zone_status_changed",
  zoneId: "dock-3",
  closed: true,
  reachable: false,
  reason: "Close Dock 3 after a damaged leveler is reported.",
};

export function createCedarPointReadyDraft(plan: PlanSnapshot): PlanSnapshot {
  return deepFreeze(
    PlanSnapshotSchema.parse({
      ...plan,
      tasks: plan.tasks.map((task) =>
        task.id === "stage-dock-3" ? { ...task, assetIds: ["forklift-9"] } : task,
      ),
    }),
  );
}

export function createCedarPointDemoEngine(): ShiftEngine {
  const created = ShiftEngine.create({
    world: cedarPointWorld,
    plan: cedarPointInitialPlan,
    authorityPolicy: cedarPointAuthorityPolicy,
    rehearsalPolicy: cedarPointRehearsalPolicy,
    actor: cedarPointPlanningAgent,
    occurredAt: "2026-09-15T21:45:00-04:00",
  });
  if (!created.ok) {
    throw new Error(`Invalid Cedar Point demo seed: ${created.error.code}`);
  }

  return created.value;
}

export function reconcileCedarPointPlan(engine: ShiftEngine, actor: Actor, occurredAt: string) {
  const reconciled = PlanSnapshotSchema.parse({
    ...engine.plan.snapshot,
    tasks: engine.plan.snapshot.tasks.map((task) => {
      if (task.id === "stage-dock-3") {
        return {
          ...task,
          zoneId: "dock-5",
          assetIds: ["forklift-9"],
        };
      }
      if (task.id === "dispatch-dock-3") {
        return {
          ...task,
          zoneId: "dock-5",
        };
      }
      return task;
    }),
  });

  return engine.replacePlan({
    expectedWorldRevision: engine.world.revision,
    expectedPlanRevision: engine.plan.revision,
    actor,
    occurredAt,
    plan: reconciled,
    reason: "Reconcile the plan after the Dock 3 closure by using Dock 5 overflow capacity.",
  });
}
