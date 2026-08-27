import {
  applyWorldEvent,
  compileRoute,
  deriveRequiredGateReleaseControl,
  distanceMm,
  type AppliedWorldEvent,
  type CompiledSiteRoute,
  type MovementGraph,
  type PlanProposal,
  type PointMm,
  type RouteCompositionInput,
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
  exitGateId: "gate-a",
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

export const riversideGateBRouteComposition: RouteCompositionInput = {
  id: "route-gate-b-north-loop",
  name: "Gate B north perimeter loop",
  edgeIds: [
    "edge-b-enter-north",
    "edge-b-north-west",
    "edge-b-drop-south",
    "edge-b-service-in",
    "edge-b-service-out",
    "edge-b-return-north",
    "edge-b-return-east",
    "edge-b-exit",
  ],
};

export const riversideGateARouteComposition: RouteCompositionInput = {
  id: "route-gate-a-recovered-loop",
  name: "Gate A north-in, south-out loop",
  edgeIds: [
    "edge-a-enter",
    "edge-a-north",
    "edge-a-upper-east",
    "edge-a-drop",
    "edge-a-service-in",
    "edge-a-service-out",
    "edge-a-west",
    "edge-a-return-south",
    "edge-a-exit",
  ],
};

const movementGraph: MovementGraph = {
  id: "movement-graph-riverside-v1",
  maximumTurnAngleDegrees: 150,
  nodes: [
    { id: "node-gate-a", name: "Gate A", kind: "gate", point: p(0, 15), gateId: "gate-a" },
    { id: "node-a-entry", name: "Gate A entry apron", kind: "junction", point: p(15, 15) },
    { id: "node-a-north", name: "North-west turn", kind: "junction", point: p(15, 70) },
    { id: "node-a-upper-east", name: "North staging turn", kind: "junction", point: p(45, 70) },
    { id: "node-a-drop", name: "Pour approach", kind: "junction", point: p(50, 52) },
    { id: "node-service", name: "Mixer discharge point", kind: "service", point: p(56, 45) },
    { id: "node-a-service-out", name: "South staging turn", kind: "junction", point: p(40, 42) },
    { id: "node-a-west", name: "West return", kind: "junction", point: p(20, 42) },
    { id: "node-gate-b", name: "Gate B", kind: "gate", point: p(105, 65), gateId: "gate-b" },
    { id: "node-b-north", name: "Gate B north turn", kind: "junction", point: p(105, 80) },
    {
      id: "node-b-north-west",
      name: "North perimeter west turn",
      kind: "junction",
      point: p(45, 80),
    },
    { id: "node-b-drop", name: "North staging approach", kind: "junction", point: p(42, 58) },
    { id: "node-b-service-out", name: "Gate B discharge exit", kind: "junction", point: p(42, 45) },
    { id: "node-b-return-north", name: "Gate B return north", kind: "junction", point: p(45, 75) },
    { id: "node-b-return-east", name: "Gate B return east", kind: "junction", point: p(105, 75) },
  ],
  edges: [
    {
      id: "edge-a-enter",
      name: "Gate A entry",
      fromNodeId: "node-gate-a",
      toNodeId: "node-a-entry",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-north",
      name: "Gate A north leg",
      fromNodeId: "node-a-entry",
      toNodeId: "node-a-north",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-upper-east",
      name: "North staging east leg",
      fromNodeId: "node-a-north",
      toNodeId: "node-a-upper-east",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-drop",
      name: "North staging descent",
      fromNodeId: "node-a-upper-east",
      toNodeId: "node-a-drop",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-service-in",
      name: "Gate A discharge approach",
      fromNodeId: "node-a-drop",
      toNodeId: "node-service",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-service-out",
      name: "Gate A discharge exit",
      fromNodeId: "node-service",
      toNodeId: "node-a-service-out",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-west",
      name: "Gate A west return",
      fromNodeId: "node-a-service-out",
      toNodeId: "node-a-west",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-return-south",
      name: "Gate A south return",
      fromNodeId: "node-a-west",
      toNodeId: "node-a-entry",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-a-exit",
      name: "Gate A exit",
      fromNodeId: "node-a-entry",
      toNodeId: "node-gate-a",
      controlPoints: [],
      widthMm: 7_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-enter-north",
      name: "Gate B north entry",
      fromNodeId: "node-gate-b",
      toNodeId: "node-b-north",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-north-west",
      name: "North perimeter west leg",
      fromNodeId: "node-b-north",
      toNodeId: "node-b-north-west",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-drop-south",
      name: "North perimeter descent",
      fromNodeId: "node-b-north-west",
      toNodeId: "node-b-drop",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-service-in",
      name: "Gate B discharge approach",
      fromNodeId: "node-b-drop",
      toNodeId: "node-service",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-service-out",
      name: "Gate B discharge exit",
      fromNodeId: "node-service",
      toNodeId: "node-b-service-out",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-return-north",
      name: "Gate B west return",
      fromNodeId: "node-b-service-out",
      toNodeId: "node-b-return-north",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-return-east",
      name: "Gate B east return",
      fromNodeId: "node-b-return-north",
      toNodeId: "node-b-return-east",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-exit",
      name: "Gate B exit",
      fromNodeId: "node-b-return-east",
      toNodeId: "node-gate-b",
      controlPoints: [],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-crane-shortcut",
      name: "Unsafe crane shortcut",
      fromNodeId: "node-b-north-west",
      toNodeId: "node-service",
      controlPoints: [p(75, 60)],
      widthMm: 6_000,
      nominalSpeedMmPerSecond: 500,
      traversal: "forward",
    },
    {
      id: "edge-b-narrow-shortcut",
      name: "Narrow staging shortcut",
      fromNodeId: "node-b-drop",
      toNodeId: "node-service",
      controlPoints: [],
      widthMm: 2_500,
      nominalSpeedMmPerSecond: 350,
      traversal: "forward",
    },
  ],
  groundRegions: [
    {
      id: "ground-west-hardstanding",
      name: "West site hardstanding",
      polygon: {
        id: "ground-west-hardstanding-polygon",
        points: [p(0, 0), p(100, 0), p(100, 85), p(0, 85)],
      },
      condition: "compacted",
      vehicleAccess: "open",
    },
    {
      id: "ground-east-frontage",
      name: "East paved frontage",
      polygon: {
        id: "ground-east-frontage-polygon",
        points: [p(100, 0), p(112, 0), p(112, 85), p(100, 85)],
      },
      condition: "paved",
      vehicleAccess: "open",
    },
    {
      id: "ground-soft-utility-cut",
      name: "Soft utility excavation ground",
      polygon: {
        id: "ground-soft-utility-cut-polygon",
        points: [p(62, 21), p(76, 21), p(76, 35), p(62, 35)],
      },
      condition: "soft",
      vehicleAccess: "closed",
    },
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
    routes: [baselineRoute],
    movementGraph,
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
  route: SiteRoute | CompiledSiteRoute,
  arrivals: readonly number[],
  serviceVertexIndex?: number,
): ShiftPlan["movements"] {
  const serviceAtDistanceMm =
    "serviceAtDistanceMm" in route
      ? route.serviceAtDistanceMm
      : serviceVertexIndex === undefined
        ? (() => {
            throw new Error(`Issued route ${route.id} requires a service vertex index.`);
          })()
        : distanceToVertex(route, serviceVertexIndex);
  return arrivals.map((scheduledArrivalSecond, index) => ({
    id: `movement-${index + 1}-${route.id}`,
    truckId: `truck-0${index + 1}`,
    routeId: route.id,
    scheduledArrivalSecond,
    serviceAtDistanceMm,
    serviceDwellSeconds: 480,
  }));
}

export const riversideBaselinePlan: ShiftPlan = {
  id: "plan-riverside-baseline-r4",
  title: "Issued pour sequence · revision 4",
  revision: 4,
  composedRoutes: [],
  movements: movementsFor(
    baselineRoute,
    [1_800, 2_100, 2_400, 2_700, 3_000, 3_300, 3_600, 3_900],
    5,
  ),
};

const openingWorldForCompilation = createRiversideWorld();
const candidateGateReleaseControl = deriveRequiredGateReleaseControl(openingWorldForCompilation);
export const riversideGateBCompiledRoute = compileRoute(
  openingWorldForCompilation,
  riversideGateBRouteComposition,
);
export const riversideGateACompiledRoute = compileRoute(
  openingWorldForCompilation,
  riversideGateARouteComposition,
);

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
    composedRoutes: [riversideGateBCompiledRoute],
    gateReleaseControl: candidateGateReleaseControl,
    movements: movementsFor(
      riversideGateBCompiledRoute,
      [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328],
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
    composedRoutes: [riversideGateACompiledRoute],
    gateReleaseControl: candidateGateReleaseControl,
    movements: movementsFor(
      riversideGateACompiledRoute,
      [1_800, 2_304, 2_808, 3_312, 3_816, 4_320, 4_824, 5_328],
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
