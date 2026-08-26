import {
  applyWorldEvent,
  distanceMm,
  type AppliedWorldEvent,
  type PlanProposal,
  type PointMm,
  type ShiftPlan,
  type SiteRoute,
  type SiteWorld,
  type WorldEvent,
} from "../spatial/index.js";

const p = (xMetres: number, zMetres: number): PointMm => ({
  x: xMetres * 1_000,
  z: zMetres * 1_000,
});

function distanceToVertex(route: SiteRoute, vertexIndex: number): number {
  let distance = 0;
  for (let index = 0; index < vertexIndex; index += 1) {
    const start = route.points[index];
    const end = route.points[index + 1];
    if (start !== undefined && end !== undefined) distance += distanceMm(start, end);
  }
  return distance;
}

const baselineRoute: SiteRoute = {
  id: "route-gate-a-baseline",
  name: "Gate A crossing route",
  entryGateId: "gate-a",
  nominalSpeedMmPerSecond: 500,
  reverseSegmentIndexes: [4, 6],
  points: [
    p(0, 15),
    p(30, 15),
    p(50, 32),
    p(70, 32),
    p(70, 55),
    p(60, 45),
    p(50, 38),
    p(30, 15),
    p(0, 15),
  ],
};

const gateBRoute: SiteRoute = {
  id: "route-gate-b-north-loop",
  name: "Gate B north perimeter loop",
  entryGateId: "gate-b",
  nominalSpeedMmPerSecond: 500,
  reverseSegmentIndexes: [],
  points: [
    p(105, 65),
    p(105, 80),
    p(45, 80),
    p(42, 58),
    p(56, 45),
    p(42, 45),
    p(45, 75),
    p(105, 75),
    p(105, 65),
  ],
};

const recoveredRoute: SiteRoute = {
  id: "route-gate-a-recovered-loop",
  name: "Gate A north-in, south-out loop",
  entryGateId: "gate-a",
  nominalSpeedMmPerSecond: 500,
  reverseSegmentIndexes: [],
  points: [
    p(0, 15),
    p(15, 15),
    p(15, 70),
    p(45, 70),
    p(50, 52),
    p(56, 45),
    p(40, 42),
    p(20, 42),
    p(15, 15),
    p(0, 15),
  ],
};

export function createRiversideWorld(): SiteWorld {
  return {
    id: "riverside-medical-east-wing",
    name: "Riverside Medical Center — East Wing Concrete Pour",
    revision: 12,
    planRevision: 4,
    bounds: {
      id: "site-boundary",
      points: [p(0, 0), p(112, 0), p(112, 85), p(0, 85)],
    },
    gates: [
      {
        id: "gate-a",
        name: "Gate A · service road",
        position: p(0, 15),
        widthMm: 7_000,
        state: "open",
        entryHeadwaySeconds: 60,
      },
      {
        id: "gate-b",
        name: "Gate B · east frontage",
        position: p(105, 65),
        widthMm: 6_000,
        state: "open",
        entryHeadwaySeconds: 50,
      },
    ],
    routes: [baselineRoute, gateBRoute, recoveredRoute],
    zones: [
      {
        id: "zone-site",
        name: "East-wing worksite",
        kind: "site_boundary",
        polygon: { id: "zone-site-polygon", points: [p(0, 0), p(100, 0), p(100, 85), p(0, 85)] },
        access: "open",
      },
      {
        id: "zone-west-staging",
        name: "West concrete staging",
        kind: "staging",
        polygon: {
          id: "zone-west-staging-polygon",
          points: [p(42, 40), p(58, 40), p(58, 54), p(42, 54)],
        },
        access: "open",
      },
      {
        id: "zone-pour-east-wing",
        name: "East-wing slab pour",
        kind: "pour",
        polygon: { id: "zone-pour-polygon", points: [p(55, 38), p(68, 38), p(68, 51), p(55, 51)] },
        access: "open",
      },
      {
        id: "structure-riverside-hospital",
        name: "Riverside Medical Center · occupied hospital",
        kind: "existing_structure",
        polygon: {
          id: "structure-riverside-hospital-footprint",
          points: [p(73, 4), p(98, 4), p(98, 35), p(73, 35)],
        },
        access: "closed",
        heightMm: 22_000,
      },
      {
        id: "zone-public-sidewalk",
        name: "Riverside Avenue public sidewalk",
        kind: "public_sidewalk",
        polygon: {
          id: "zone-sidewalk-polygon",
          points: [p(100, 0), p(112, 0), p(112, 85), p(100, 85)],
        },
        access: "open",
      },
      {
        id: "zone-emergency-access",
        name: "Hospital emergency access lane",
        kind: "emergency_access",
        polygon: {
          id: "zone-emergency-polygon",
          points: [p(28, 5), p(42, 5), p(42, 30), p(28, 30)],
        },
        access: "open",
      },
      {
        id: "zone-welfare",
        name: "Crew welfare compound",
        kind: "welfare",
        polygon: { id: "zone-welfare-polygon", points: [p(8, 48), p(22, 48), p(22, 62), p(8, 62)] },
        access: "open",
      },
    ],
    barriers: [
      {
        id: "barrier-water-main",
        name: "Water-main protection barrier",
        path: { id: "barrier-water-main-path", points: [p(48, 24), p(48, 36)] },
        clearanceMm: 1_500,
        movable: true,
      },
      {
        id: "barrier-sidewalk",
        name: "Public protection barrier",
        path: { id: "barrier-sidewalk-path", points: [p(99, 0), p(99, 55)] },
        clearanceMm: 500,
        movable: false,
      },
    ],
    crane: {
      id: "crane-tc1",
      name: "Tower crane TC-1",
      centre: p(75, 60),
      exclusionRadiusMm: 12_000,
    },
    crews: [
      {
        id: "crew-path-formwork",
        crewId: "crew-formwork",
        name: "Formwork crew crossing",
        path: { id: "worker-path-formwork", points: [p(35, 32), p(75, 32)] },
        activeWindows: [{ startSecond: 1_600, endSecond: 6_600 }],
        walkingSpeedMmPerSecond: 1_300,
        memberCount: 6,
      },
      {
        id: "crew-path-pump",
        crewId: "crew-pump",
        name: "Pump crew approach",
        path: { id: "worker-path-pump", points: [p(66, 37), p(72, 42)] },
        activeWindows: [{ startSecond: 1_600, endSecond: 6_600 }],
        walkingSpeedMmPerSecond: 900,
        memberCount: 3,
      },
    ],
    trucks: [
      {
        id: "truck-01",
        label: "Mixer 01",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 1_700, endSecond: 1_900 },
      },
      {
        id: "truck-02",
        label: "Mixer 02",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 1_950, endSecond: 2_400 },
      },
      {
        id: "truck-03",
        label: "Mixer 03",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 2_250, endSecond: 2_850 },
      },
      {
        id: "truck-04",
        label: "Mixer 04",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 2_550, endSecond: 3_350 },
      },
      {
        id: "truck-05",
        label: "Mixer 05",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 2_850, endSecond: 3_850 },
      },
      {
        id: "truck-06",
        label: "Mixer 06",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 3_150, endSecond: 4_350 },
      },
      {
        id: "truck-07",
        label: "Mixer 07",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 3_450, endSecond: 4_850 },
      },
      {
        id: "truck-08",
        label: "Mixer 08",
        capacityCubicYards: 10,
        arrivalWindow: { startSecond: 3_750, endSecond: 5_400 },
      },
    ],
    pourRequirement: {
      zoneId: "zone-pour-east-wing",
      requiredVolumeCubicYards: 80,
      plannedPumpRateCubicYardsPerHour: 75,
      dischargeCapacity: 1,
    },
    lockedConstraints: [],
    notes: [],
    settings: {
      timeStepSeconds: 1,
      horizonSeconds: 7_200,
      truckRadiusMm: 1_500,
      workerVehicleClearanceMm: 6_000,
      vehicleVehicleClearanceMm: 3_000,
    },
  };
}

function movementsFor(
  route: SiteRoute,
  arrivals: readonly number[],
  serviceVertexIndex: number,
): ShiftPlan["movements"] {
  return arrivals.map((scheduledArrivalSecond, index) => ({
    id: `movement-${index + 1}-${route.id}`,
    truckId: `truck-0${index + 1}`,
    routeId: route.id,
    scheduledArrivalSecond,
    serviceAtDistanceMm: distanceToVertex(route, serviceVertexIndex),
    serviceDwellSeconds: 480,
  }));
}

export const riversideBaselinePlan: ShiftPlan = {
  id: "plan-riverside-baseline-r4",
  title: "Issued pour sequence · revision 4",
  revision: 4,
  movements: movementsFor(
    baselineRoute,
    [1_800, 2_100, 2_400, 2_700, 3_000, 3_300, 3_600, 3_900],
    5,
  ),
};

export const riversideGateBProposal: PlanProposal = {
  id: "proposal-gate-b-north-loop",
  title: "Stage mixers through Gate B on the north loop",
  createdAt: "2026-08-26T17:42:00.000Z",
  baseWorldRevision: 12,
  basePlanRevision: 4,
  plan: {
    id: "plan-gate-b-north-loop",
    title: "Gate B north-perimeter sequence",
    revision: 5,
    movements: movementsFor(
      gateBRoute,
      [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328],
      4,
    ),
  },
  rationale: [
    "Separate mixer arrivals by the Gate B headway.",
    "Keep trucks north of the formwork crossing and emergency access lane.",
    "Use a continuous loop with no reversing segment.",
  ],
  affectedObjectIds: ["gate-b", "route-gate-b-north-loop", "zone-west-staging"],
  uncertainties: [
    {
      id: "uncertainty-sidewalk-control",
      targetId: "gate-b",
      message: "Gate B access depends on temporary control of the Riverside Avenue frontage.",
      position: p(105, 65),
      confidence: "medium",
    },
  ],
};

export const riversideHumanConstraintEvent: WorldEvent = {
  id: "event-superintendent-frontage-lock",
  expectedWorldRevision: 12,
  actorId: "superintendent-maya-chen",
  occurredAt: "2026-08-26T17:44:00.000Z",
  summary: "Keep Gate B closed and the Riverside Avenue sidewalk open to the public.",
  changes: [
    {
      kind: "set_gate_state",
      constraintId: "constraint-gate-b-closed",
      gateId: "gate-b",
      state: "closed",
    },
    {
      kind: "lock_zone_access",
      constraintId: "constraint-sidewalk-open",
      zoneId: "zone-public-sidewalk",
      access: "open",
      prohibitedFor: "vehicles",
    },
  ],
};

export const riversideRecoveredProposal: PlanProposal = {
  id: "proposal-gate-a-recovered-loop",
  title: "Recover through Gate A with a north-in, south-out loop",
  createdAt: "2026-08-26T17:44:08.000Z",
  baseWorldRevision: 13,
  basePlanRevision: 5,
  plan: {
    id: "plan-gate-a-recovered-loop",
    title: "Gate A protected-loop sequence",
    revision: 6,
    movements: movementsFor(
      recoveredRoute,
      [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328],
      5,
    ),
  },
  rationale: [
    "Honor the locked Gate B and public-sidewalk constraints.",
    "Pass north of the emergency lane before turning toward the pour.",
    "Stagger mixer arrivals beyond Gate A's entry headway.",
    "Use a forward-only circulation loop outside the crane and formwork paths.",
  ],
  affectedObjectIds: ["gate-a", "route-gate-a-recovered-loop", "zone-west-staging"],
  uncertainties: [
    {
      id: "uncertainty-north-turn-radius",
      targetId: "route-gate-a-recovered-loop",
      message: "Survey the north-west corner before the 05:45 gate briefing.",
      position: p(15, 70),
      confidence: "high",
    },
  ],
};

export interface RiversideScenario {
  readonly initialWorld: SiteWorld;
  readonly baselinePlan: ShiftPlan;
  readonly firstProposal: PlanProposal;
  readonly humanConstraintEvent: WorldEvent;
  readonly constrainedWorld: SiteWorld;
  readonly appliedHumanEvent: AppliedWorldEvent;
  readonly recoveredProposal: PlanProposal;
}

export function createRiversideScenario(): RiversideScenario {
  const initialWorld = createRiversideWorld();
  const applied = applyWorldEvent(initialWorld, riversideHumanConstraintEvent);
  const constrainedWorld = { ...applied.world, planRevision: 5 };
  return {
    initialWorld,
    baselinePlan: riversideBaselinePlan,
    firstProposal: riversideGateBProposal,
    humanConstraintEvent: riversideHumanConstraintEvent,
    constrainedWorld,
    appliedHumanEvent: applied.receipt,
    recoveredProposal: riversideRecoveredProposal,
  };
}
