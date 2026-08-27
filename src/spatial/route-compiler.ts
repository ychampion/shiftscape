import type {
  BarrierPositionConstraint,
  CompiledSiteRoute,
  GateStateConstraint,
  GroundCondition,
  GroundConditionConstraint,
  Millimetres,
  MovementGraphEdge,
  MovementGraphNode,
  PointMm,
  PolygonMm,
  PolylineMm,
  RouteCompositionInput,
  ShiftPlan,
  SiteRoute,
  SiteWorld,
} from "./contracts.js";
import {
  assertPointMm,
  assertPolygon,
  distanceMm,
  distancePointToSegmentMm,
  pointInPolygon,
} from "./geometry.js";

export type RouteCompilationErrorCode =
  | "invalid_graph"
  | "invalid_route_identity"
  | "empty_route"
  | "unknown_edge"
  | "repeated_edge"
  | "discontinuity"
  | "zero_length_edge"
  | "illegal_start"
  | "illegal_end"
  | "illegal_traversal"
  | "illegal_service_traversal"
  | "unsafe_turn"
  | "u_turn"
  | "closed_gate"
  | "gate_too_narrow"
  | "edge_too_narrow"
  | "out_of_bounds"
  | "barrier_conflict"
  | "protected_zone"
  | "crane_conflict"
  | "no_truck_area"
  | "ground_condition"
  | "compiled_route_mismatch"
  | "duplicate_route";

export class RouteCompilationError extends Error {
  readonly code: RouteCompilationErrorCode;
  readonly subjectId: string | undefined;

  constructor(code: RouteCompilationErrorCode, message: string, subjectId?: string) {
    super(message);
    this.name = "RouteCompilationError";
    this.code = code;
    this.subjectId = subjectId;
  }
}

const DRIVABLE_GROUND = new Set<GroundCondition>(["paved", "compacted", "firm", "gravel"]);
const U_TURN_THRESHOLD_DEGREES = 170;

function fail(code: RouteCompilationErrorCode, message: string, subjectId?: string): never {
  throw new RouteCompilationError(code, message, subjectId);
}

function samePoint(left: PointMm, right: PointMm): boolean {
  return left.x === right.x && left.z === right.z;
}

function orientation(a: PointMm, b: PointMm, c: PointMm): number {
  return (b.z - a.z) * (c.x - b.x) - (b.x - a.x) * (c.z - b.z);
}

function pointOnSegment(point: PointMm, start: PointMm, end: PointMm): boolean {
  return (
    point.x >= Math.min(start.x, end.x) &&
    point.x <= Math.max(start.x, end.x) &&
    point.z >= Math.min(start.z, end.z) &&
    point.z <= Math.max(start.z, end.z)
  );
}

function segmentsIntersect(
  leftStart: PointMm,
  leftEnd: PointMm,
  rightStart: PointMm,
  rightEnd: PointMm,
): boolean {
  const first = orientation(leftStart, leftEnd, rightStart);
  const second = orientation(leftStart, leftEnd, rightEnd);
  const third = orientation(rightStart, rightEnd, leftStart);
  const fourth = orientation(rightStart, rightEnd, leftEnd);
  const oppositeSigns = (left: number, right: number) =>
    (left > 0 && right < 0) || (left < 0 && right > 0);
  if (oppositeSigns(first, second) && oppositeSigns(third, fourth)) return true;
  return (
    (first === 0 && pointOnSegment(rightStart, leftStart, leftEnd)) ||
    (second === 0 && pointOnSegment(rightEnd, leftStart, leftEnd)) ||
    (third === 0 && pointOnSegment(leftStart, rightStart, rightEnd)) ||
    (fourth === 0 && pointOnSegment(leftEnd, rightStart, rightEnd))
  );
}

function distanceSegmentToSegmentMm(
  leftStart: PointMm,
  leftEnd: PointMm,
  rightStart: PointMm,
  rightEnd: PointMm,
): Millimetres {
  if (segmentsIntersect(leftStart, leftEnd, rightStart, rightEnd)) return 0;
  return Math.min(
    distancePointToSegmentMm(leftStart, rightStart, rightEnd),
    distancePointToSegmentMm(leftEnd, rightStart, rightEnd),
    distancePointToSegmentMm(rightStart, leftStart, leftEnd),
    distancePointToSegmentMm(rightEnd, leftStart, leftEnd),
  );
}

function routeDistanceToPolylineMm(
  routePoints: readonly PointMm[],
  polyline: PolylineMm,
): Millimetres {
  let minimum = Number.MAX_SAFE_INTEGER;
  for (let routeIndex = 0; routeIndex < routePoints.length - 1; routeIndex += 1) {
    const routeStart = routePoints[routeIndex];
    const routeEnd = routePoints[routeIndex + 1];
    if (routeStart === undefined || routeEnd === undefined) continue;
    for (let pathIndex = 0; pathIndex < polyline.points.length - 1; pathIndex += 1) {
      const pathStart = polyline.points[pathIndex];
      const pathEnd = polyline.points[pathIndex + 1];
      if (pathStart === undefined || pathEnd === undefined) continue;
      minimum = Math.min(
        minimum,
        distanceSegmentToSegmentMm(routeStart, routeEnd, pathStart, pathEnd),
      );
    }
  }
  return minimum;
}

function routeDistanceToPolygonMm(
  routePoints: readonly PointMm[],
  polygon: PolygonMm,
): Millimetres {
  if (routePoints.some((point) => pointInPolygon(point, polygon))) return 0;
  const boundary: PolylineMm = {
    id: `${polygon.id}:boundary`,
    points: [...polygon.points, polygon.points[0] as PointMm],
  };
  return routeDistanceToPolylineMm(routePoints, boundary);
}

function headingChangeDegrees(previous: PointMm, vertex: PointMm, next: PointMm): number {
  const incomingX = vertex.x - previous.x;
  const incomingZ = vertex.z - previous.z;
  const outgoingX = next.x - vertex.x;
  const outgoingZ = next.z - vertex.z;
  const incomingLength = Math.hypot(incomingX, incomingZ);
  const outgoingLength = Math.hypot(outgoingX, outgoingZ);
  if (incomingLength === 0 || outgoingLength === 0) return 180;
  const cosine = Math.max(
    -1,
    Math.min(
      1,
      (incomingX * outgoingX + incomingZ * outgoingZ) / (incomingLength * outgoingLength),
    ),
  );
  return (Math.acos(cosine) * 180) / Math.PI;
}

function uniqueById<T extends { readonly id: string }>(
  items: readonly T[],
  label: string,
): ReadonlyMap<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    if (result.has(item.id)) {
      fail("invalid_graph", `Movement graph contains duplicate ${label} ID ${item.id}.`, item.id);
    }
    result.set(item.id, item);
  }
  return result;
}

function graphIndexes(world: SiteWorld): {
  readonly nodes: ReadonlyMap<string, MovementGraphNode>;
  readonly edges: ReadonlyMap<string, MovementGraphEdge>;
} {
  const graph = world.movementGraph;
  if (
    !Number.isFinite(graph.maximumTurnAngleDegrees) ||
    graph.maximumTurnAngleDegrees <= 0 ||
    graph.maximumTurnAngleDegrees >= 180
  ) {
    fail("invalid_graph", "Movement graph maximumTurnAngleDegrees must be between 0 and 180.");
  }
  const nodes = uniqueById(graph.nodes, "node");
  const edges = uniqueById(graph.edges, "edge");
  uniqueById(graph.groundRegions, "ground-region");
  for (const node of graph.nodes) {
    try {
      assertPointMm(node.point, `movementGraph node ${node.id}`);
    } catch (error) {
      fail("invalid_graph", error instanceof Error ? error.message : String(error), node.id);
    }
    if (node.kind === "gate") {
      if (node.gateId === undefined) {
        fail("invalid_graph", `Gate node ${node.id} must reference a site gate.`, node.id);
      }
      const gate = world.gates.find((candidate) => candidate.id === node.gateId);
      if (gate === undefined || !samePoint(node.point, gate.position)) {
        fail(
          "invalid_graph",
          `Gate node ${node.id} must match the referenced site gate position.`,
          node.id,
        );
      }
    } else if (node.gateId !== undefined) {
      fail("invalid_graph", `Only gate nodes may reference a site gate.`, node.id);
    }
  }
  for (const edge of graph.edges) {
    if (!nodes.has(edge.fromNodeId) || !nodes.has(edge.toNodeId)) {
      fail("invalid_graph", `Edge ${edge.id} references an unknown graph node.`, edge.id);
    }
    if (!Number.isSafeInteger(edge.widthMm) || edge.widthMm <= 0) {
      fail("invalid_graph", `Edge ${edge.id} must have a positive integer width.`, edge.id);
    }
    if (!Number.isSafeInteger(edge.nominalSpeedMmPerSecond) || edge.nominalSpeedMmPerSecond <= 0) {
      fail("invalid_graph", `Edge ${edge.id} must have a positive integer speed.`, edge.id);
    }
    for (const [index, point] of edge.controlPoints.entries()) {
      try {
        assertPointMm(point, `${edge.id}.controlPoints[${index}]`);
      } catch (error) {
        fail("invalid_graph", error instanceof Error ? error.message : String(error), edge.id);
      }
    }
  }
  for (const region of graph.groundRegions) {
    try {
      assertPolygon(region.polygon);
    } catch (error) {
      fail("invalid_graph", error instanceof Error ? error.message : String(error), region.id);
    }
  }
  for (const constraint of world.lockedConstraints) {
    if (
      constraint.kind === "ground_condition" &&
      !graph.groundRegions.some((region) => region.id === constraint.groundRegionId)
    ) {
      fail(
        "invalid_graph",
        `Ground constraint ${constraint.id} references unknown region ${constraint.groundRegionId}.`,
        constraint.id,
      );
    }
  }
  return { nodes, edges };
}

function effectiveGateState(world: SiteWorld, gateId: string): "open" | "closed" {
  const gate = world.gates.find((candidate) => candidate.id === gateId);
  if (gate === undefined) fail("invalid_graph", `Unknown site gate ${gateId}.`, gateId);
  const lock = world.lockedConstraints.find(
    (constraint): constraint is GateStateConstraint =>
      constraint.kind === "gate_state" && constraint.gateId === gateId,
  );
  return lock?.requiredState ?? gate.state;
}

function effectiveGround(
  world: SiteWorld,
  regionId: string,
): { readonly condition: GroundCondition; readonly access: "open" | "closed" } {
  const region = world.movementGraph.groundRegions.find((candidate) => candidate.id === regionId);
  if (region === undefined) fail("invalid_graph", `Unknown ground region ${regionId}.`, regionId);
  const lock = world.lockedConstraints.find(
    (constraint): constraint is GroundConditionConstraint =>
      constraint.kind === "ground_condition" && constraint.groundRegionId === regionId,
  );
  return {
    condition: lock?.requiredCondition ?? region.condition,
    access: lock?.requiredVehicleAccess ?? region.vehicleAccess,
  };
}

function validateGate(world: SiteWorld, node: MovementGraphNode): void {
  const gateId = node.gateId;
  if (gateId === undefined) fail("invalid_graph", `Gate node ${node.id} has no gate ID.`, node.id);
  const gate = world.gates.find((candidate) => candidate.id === gateId);
  if (gate === undefined) fail("invalid_graph", `Unknown site gate ${gateId}.`, gateId);
  if (effectiveGateState(world, gateId) === "closed") {
    fail("closed_gate", `Route cannot traverse closed gate ${gateId}.`, gateId);
  }
  const vehicleWidthMm = world.settings.truckRadiusMm * 2;
  if (gate.widthMm < vehicleWidthMm) {
    fail(
      "gate_too_narrow",
      `Gate ${gateId} is ${gate.widthMm}mm wide; the truck requires ${vehicleWidthMm}mm.`,
      gateId,
    );
  }
}

function validateTurns(
  world: SiteWorld,
  points: readonly PointMm[],
  segmentEdgeIds: readonly string[],
): void {
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const vertex = points[index];
    const next = points[index + 1];
    if (previous === undefined || vertex === undefined || next === undefined) continue;
    const change = headingChangeDegrees(previous, vertex, next);
    const subject = segmentEdgeIds[index] ?? segmentEdgeIds[index - 1];
    if (change >= U_TURN_THRESHOLD_DEGREES) {
      fail("u_turn", `Route makes a ${Math.round(change)}° U-turn at vertex ${index}.`, subject);
    }
    if (change > world.movementGraph.maximumTurnAngleDegrees) {
      fail(
        "unsafe_turn",
        `Route turn ${Math.round(change)}° exceeds the ${world.movementGraph.maximumTurnAngleDegrees}° limit.`,
        subject,
      );
    }
  }
}

function validateSpatialConstraints(world: SiteWorld, points: readonly PointMm[]): void {
  const truckRadiusMm = world.settings.truckRadiusMm;
  for (const point of points) {
    if (!pointInPolygon(point, world.bounds)) {
      fail("out_of_bounds", "Compiled route leaves the site bounds.");
    }
  }
  for (const barrier of world.barriers) {
    const positionLock = world.lockedConstraints.find(
      (constraint): constraint is BarrierPositionConstraint =>
        constraint.kind === "barrier_position" && constraint.barrierId === barrier.id,
    );
    const path = positionLock?.requiredPath ?? barrier.path;
    const clearance = routeDistanceToPolylineMm(points, path);
    const required = truckRadiusMm + barrier.clearanceMm;
    if (clearance <= required) {
      fail(
        "barrier_conflict",
        `Route is ${clearance}mm from ${barrier.id}; ${required}mm clearance is required.`,
        barrier.id,
      );
    }
  }
  for (const zone of world.zones) {
    if (zone.kind === "no_truck") continue;
    const vehicleLock = world.lockedConstraints.find(
      (constraint) =>
        constraint.kind === "zone_access" &&
        constraint.zoneId === zone.id &&
        (constraint.prohibitedFor === "vehicles" || constraint.prohibitedFor === "all"),
    );
    const intrinsicallyProtected = zone.kind === "emergency_access";
    const prohibited =
      zone.access === "closed" || intrinsicallyProtected || vehicleLock !== undefined;
    if (!prohibited || zone.kind === "site_boundary") continue;
    if (routeDistanceToPolygonMm(points, zone.polygon) <= truckRadiusMm) {
      fail(
        "protected_zone",
        `Route conflicts with protected or closed vehicle zone ${zone.id}.`,
        zone.id,
      );
    }
  }
  for (const zone of world.zones) {
    if (
      zone.kind === "no_truck" &&
      routeDistanceToPolygonMm(points, zone.polygon) <= truckRadiusMm
    ) {
      fail("no_truck_area", `Route enters no-truck zone ${zone.id}.`, zone.id);
    }
  }
  for (const constraint of world.lockedConstraints) {
    if (
      constraint.kind === "no_truck_area" &&
      routeDistanceToPolygonMm(points, constraint.area) <= truckRadiusMm
    ) {
      fail("no_truck_area", `Route enters locked no-truck area ${constraint.id}.`, constraint.id);
    }
  }
  const craneClearance = world.crane.exclusionRadiusMm + truckRadiusMm;
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (start === undefined || end === undefined) continue;
    if (distancePointToSegmentMm(world.crane.centre, start, end) < craneClearance) {
      fail(
        "crane_conflict",
        `Route enters the ${craneClearance}mm vehicle clearance around ${world.crane.id}.`,
        world.crane.id,
      );
    }
  }
  for (const region of world.movementGraph.groundRegions) {
    const effective = effectiveGround(world, region.id);
    if (effective.access === "open" && DRIVABLE_GROUND.has(effective.condition)) continue;
    if (routeDistanceToPolygonMm(points, region.polygon) <= truckRadiusMm) {
      fail(
        "ground_condition",
        `Route enters ${effective.condition} or vehicle-closed ground region ${region.id}.`,
        region.id,
      );
    }
  }
}

export interface MovementGraphEdgeBlockReason {
  readonly code: RouteCompilationErrorCode;
  readonly message: string;
  readonly subjectId?: string;
}

export interface MovementGraphEdgeAvailability {
  readonly available: boolean;
  readonly blockedReasons: readonly MovementGraphEdgeBlockReason[];
}

/**
 * Inspect constraints that can be decided for one server-owned edge. Route-wide
 * continuity, service-visit, and turning rules remain compiler decisions.
 */
export function inspectMovementGraphEdge(
  world: SiteWorld,
  edgeId: string,
): MovementGraphEdgeAvailability {
  const { nodes, edges } = graphIndexes(world);
  const edge = edges.get(edgeId);
  if (edge === undefined) fail("unknown_edge", `Unknown movement-graph edge ${edgeId}.`, edgeId);
  const from = nodes.get(edge.fromNodeId) as MovementGraphNode;
  const to = nodes.get(edge.toNodeId) as MovementGraphNode;
  const blockedReasons: MovementGraphEdgeBlockReason[] = [];
  const capture = (action: () => void) => {
    try {
      action();
    } catch (error) {
      if (!(error instanceof RouteCompilationError)) throw error;
      if (
        !blockedReasons.some(
          (candidate) => candidate.code === error.code && candidate.subjectId === error.subjectId,
        )
      ) {
        blockedReasons.push({
          code: error.code,
          message: error.message,
          ...(error.subjectId === undefined ? {} : { subjectId: error.subjectId }),
        });
      }
    }
  };
  if (edge.widthMm < world.settings.truckRadiusMm * 2) {
    blockedReasons.push({
      code: "edge_too_narrow",
      message: `Edge ${edge.id} is ${edge.widthMm}mm wide; the truck requires ${world.settings.truckRadiusMm * 2}mm.`,
      subjectId: edge.id,
    });
  }
  if (from.kind === "gate") capture(() => validateGate(world, from));
  if (to.kind === "gate" && to.id !== from.id) capture(() => validateGate(world, to));
  capture(() => validateSpatialConstraints(world, [from.point, ...edge.controlPoints, to.point]));
  return {
    available: blockedReasons.length === 0,
    blockedReasons,
  };
}

/**
 * Deterministically compile an ordered edge sequence against the live,
 * server-owned site graph. The input has no coordinate-bearing fields.
 */
export function compileRoute(world: SiteWorld, input: RouteCompositionInput): CompiledSiteRoute {
  if (input.id.trim().length === 0 || input.name.trim().length === 0) {
    fail("invalid_route_identity", "Compiled route ID and name are required.");
  }
  if (input.edgeIds.length === 0) fail("empty_route", "A route must contain at least one edge.");
  const { nodes, edges } = graphIndexes(world);
  const seenEdgeIds = new Set<string>();
  const selected = input.edgeIds.map((edgeId) => {
    if (seenEdgeIds.has(edgeId)) {
      fail("repeated_edge", `Route repeats edge ${edgeId}.`, edgeId);
    }
    seenEdgeIds.add(edgeId);
    const edge = edges.get(edgeId);
    if (edge === undefined) fail("unknown_edge", `Unknown movement-graph edge ${edgeId}.`, edgeId);
    return edge;
  });
  const firstEdge = selected[0] as MovementGraphEdge;
  const lastEdge = selected.at(-1) as MovementGraphEdge;
  const firstNode = nodes.get(firstEdge.fromNodeId) as MovementGraphNode;
  const lastNode = nodes.get(lastEdge.toNodeId) as MovementGraphNode;
  if (firstNode.kind !== "gate") {
    fail("illegal_start", `Route must start at a gate node, not ${firstNode.id}.`, firstNode.id);
  }
  if (lastNode.kind !== "gate") {
    fail("illegal_end", `Route must end at a gate node, not ${lastNode.id}.`, lastNode.id);
  }
  validateGate(world, firstNode);
  if (lastNode.id !== firstNode.id) validateGate(world, lastNode);

  const points: PointMm[] = [firstNode.point];
  const reverseSegmentIndexes: number[] = [];
  const segmentEdgeIds: string[] = [];
  let serviceAtDistanceMm: number | undefined;
  let serviceVisits = 0;
  let traversedDistanceMm = 0;
  let previousEdge: MovementGraphEdge | undefined;

  for (const edge of selected) {
    if (previousEdge !== undefined && previousEdge.toNodeId !== edge.fromNodeId) {
      fail("discontinuity", `Edge ${edge.id} does not continue from ${previousEdge.id}.`, edge.id);
    }
    const from = nodes.get(edge.fromNodeId) as MovementGraphNode;
    const to = nodes.get(edge.toNodeId) as MovementGraphNode;
    if (previousEdge !== undefined && from.kind === "gate") {
      fail("illegal_traversal", `Route traverses intermediate gate node ${from.id}.`, from.id);
    }
    const edgePoints = [from.point, ...edge.controlPoints, to.point];
    for (let index = 1; index < edgePoints.length; index += 1) {
      const start = edgePoints[index - 1] as PointMm;
      const end = edgePoints[index] as PointMm;
      if (samePoint(start, end)) {
        fail("zero_length_edge", `Edge ${edge.id} contains a zero-length segment.`, edge.id);
      }
      const segmentIndex = points.length - 1;
      points.push(end);
      segmentEdgeIds.push(edge.id);
      if (edge.traversal === "reverse") reverseSegmentIndexes.push(segmentIndex);
      traversedDistanceMm += distanceMm(start, end);
    }
    if (to.kind === "service") {
      serviceVisits += 1;
      serviceAtDistanceMm = traversedDistanceMm;
    }
    previousEdge = edge;
  }
  if (serviceVisits !== 1 || serviceAtDistanceMm === undefined) {
    fail(
      "illegal_service_traversal",
      `Route must traverse exactly one service node; received ${serviceVisits}.`,
    );
  }
  if (serviceAtDistanceMm <= 0 || serviceAtDistanceMm >= traversedDistanceMm) {
    fail(
      "illegal_service_traversal",
      "The service node must be strictly between the route entry and exit.",
    );
  }
  const requiredWidthMm = world.settings.truckRadiusMm * 2;
  for (const edge of selected) {
    if (edge.widthMm < requiredWidthMm) {
      fail(
        "edge_too_narrow",
        `Edge ${edge.id} is ${edge.widthMm}mm wide; the truck requires ${requiredWidthMm}mm.`,
        edge.id,
      );
    }
  }
  validateTurns(world, points, segmentEdgeIds);
  validateSpatialConstraints(world, points);
  return {
    id: input.id,
    name: input.name,
    points,
    entryGateId: firstNode.gateId as string,
    exitGateId: lastNode.gateId as string,
    nominalSpeedMmPerSecond: Math.min(...selected.map((edge) => edge.nominalSpeedMmPerSecond)),
    reverseSegmentIndexes,
    edgeIds: [...input.edgeIds],
    serviceAtDistanceMm,
  };
}

export function isCompiledSiteRoute(route: SiteRoute): route is CompiledSiteRoute {
  return "edgeIds" in route && "serviceAtDistanceMm" in route;
}

function sameCompiledRoute(left: CompiledSiteRoute, right: CompiledSiteRoute): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.entryGateId === right.entryGateId &&
    left.exitGateId === right.exitGateId &&
    left.nominalSpeedMmPerSecond === right.nominalSpeedMmPerSecond &&
    left.serviceAtDistanceMm === right.serviceAtDistanceMm &&
    JSON.stringify(left.edgeIds) === JSON.stringify(right.edgeIds) &&
    JSON.stringify(left.points) === JSON.stringify(right.points) &&
    JSON.stringify(left.reverseSegmentIndexes) === JSON.stringify(right.reverseSegmentIndexes)
  );
}

/** Recompile persisted plan-owned routes and reject any derived-field tampering. */
export function validateCompiledRoutes(world: SiteWorld, plan: ShiftPlan): void {
  graphIndexes(world);
  const seen = new Set(world.routes.map((route) => route.id));
  if (seen.size !== world.routes.length) {
    fail("duplicate_route", "Issued route IDs must be unique.");
  }
  for (const route of plan.composedRoutes) {
    if (seen.has(route.id)) {
      fail("duplicate_route", `Route ID ${route.id} is not unique in this plan.`, route.id);
    }
    seen.add(route.id);
    const expected = compileRoute(world, {
      id: route.id,
      name: route.name,
      edgeIds: route.edgeIds,
    });
    if (!sameCompiledRoute(route, expected)) {
      fail(
        "compiled_route_mismatch",
        `Compiled route ${route.id} does not match its graph edge sequence.`,
        route.id,
      );
    }
  }
}

/** Resolve issued and plan-owned routes through one authoritative lookup path. */
export function resolvePlanRoutes(world: SiteWorld, plan: ShiftPlan): readonly SiteRoute[] {
  return [...world.routes, ...plan.composedRoutes];
}

export function resolvePlanRoute(world: SiteWorld, plan: ShiftPlan, routeId: string): SiteRoute {
  const route = resolvePlanRoutes(world, plan).find((candidate) => candidate.id === routeId);
  if (route === undefined) throw new Error(`Unknown route ${routeId}.`);
  return route;
}
