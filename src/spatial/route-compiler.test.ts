import { describe, expect, it } from "vitest";

import {
  createRiversideScenario,
  createRiversideWorld,
  riversideGateARouteComposition,
  riversideGateBRouteComposition,
} from "../site/index.js";
import {
  compileRoute,
  polylineLengthMm,
  rehearseProposal,
  resolvePlanRoute,
  RouteCompilationError,
  validateCompiledRoutes,
  type RouteCompilationErrorCode,
  type SiteWorld,
} from "./index.js";

function expectCompilationError(action: () => unknown, code: RouteCompilationErrorCode): void {
  try {
    action();
    throw new Error(`Expected route compilation to fail with ${code}.`);
  } catch (error) {
    expect(error).toBeInstanceOf(RouteCompilationError);
    expect((error as RouteCompilationError).code).toBe(code);
  }
}

function withEdge(
  world: SiteWorld,
  edgeId: string,
  update: (
    edge: SiteWorld["movementGraph"]["edges"][number],
  ) => SiteWorld["movementGraph"]["edges"][number],
): SiteWorld {
  return {
    ...world,
    movementGraph: {
      ...world.movementGraph,
      edges: world.movementGraph.edges.map((edge) => (edge.id === edgeId ? update(edge) : edge)),
    },
  };
}

describe("server-owned movement graph route compiler", () => {
  it("deterministically compiles materially different Gate B and Gate A loops", () => {
    const world = createRiversideWorld();
    const before = structuredClone(world);
    const gateB = compileRoute(world, riversideGateBRouteComposition);
    const gateA = compileRoute(world, riversideGateARouteComposition);

    expect(world).toEqual(before);
    expect(world.routes.map((route) => route.id)).toEqual(["route-gate-a-baseline"]);
    expect(gateB).toMatchObject({
      entryGateId: "gate-b",
      exitGateId: "gate-b",
      nominalSpeedMmPerSecond: 500,
      reverseSegmentIndexes: [],
      serviceAtDistanceMm: 116_309,
    });
    expect(gateA).toMatchObject({
      entryGateId: "gate-a",
      exitGateId: "gate-a",
      nominalSpeedMmPerSecond: 500,
      reverseSegmentIndexes: [],
      serviceAtDistanceMm: 127_902,
    });
    expect(polylineLengthMm(gateB)).toBe(230_459);
    expect(polylineLengthMm(gateA)).toBe(206_640);
    expect(gateB.points).not.toEqual(gateA.points);
    expect(new Set(gateB.edgeIds)).not.toEqual(new Set(gateA.edgeIds));

    const plan = {
      id: "plan-route-resolution",
      title: "Route resolution",
      revision: 5,
      composedRoutes: [gateB],
      movements: [],
    };
    expect(resolvePlanRoute(world, plan, gateB.id)).toEqual(gateB);
    expectCompilationError(
      () =>
        validateCompiledRoutes(world, {
          ...plan,
          composedRoutes: [
            {
              ...gateB,
              points: gateB.points.map((point, index) =>
                index === 1 ? { ...point, x: point.x + 1 } : point,
              ),
            },
          ],
        }),
      "compiled_route_mismatch",
    );
  });

  it("composes a valid cross-gate route that is not stored as a complete answer", () => {
    const world = createRiversideWorld();
    const edgeIds = [
      "edge-a-enter",
      "edge-a-north",
      "edge-a-upper-east",
      "edge-a-drop",
      "edge-a-service-in",
      "edge-b-service-out",
      "edge-b-return-north",
      "edge-b-return-east",
      "edge-b-exit",
    ];

    expect(world.routes.every((route) => route.id !== "route-cross-gate-composed")).toBe(true);
    expect([
      riversideGateARouteComposition.edgeIds,
      riversideGateBRouteComposition.edgeIds,
    ]).not.toContainEqual(edgeIds);

    const route = compileRoute(world, {
      id: "route-cross-gate-composed",
      name: "Gate A entry · Gate B exit",
      edgeIds,
    });

    expect(route.entryGateId).toBe("gate-a");
    expect(route.exitGateId).toBe("gate-b");
    expect(route.edgeIds).toEqual(edgeIds);
    expect(route.points.at(-1)).toEqual(world.gates.find((gate) => gate.id === "gate-b")?.position);
    expect(route.serviceAtDistanceMm).toBeGreaterThan(0);
  });

  it("rejects empty, unknown, repeated, discontinuous, and duplicate graph edges", () => {
    const world = createRiversideWorld();
    expectCompilationError(
      () => compileRoute(world, { id: "route-empty", name: "Empty", edgeIds: [] }),
      "empty_route",
    );
    expectCompilationError(
      () =>
        compileRoute(world, {
          id: "route-unknown",
          name: "Unknown",
          edgeIds: ["edge-not-present"],
        }),
      "unknown_edge",
    );
    expectCompilationError(
      () =>
        compileRoute(world, {
          ...riversideGateARouteComposition,
          id: "route-repeated",
          edgeIds: [
            riversideGateARouteComposition.edgeIds[0] as string,
            riversideGateARouteComposition.edgeIds[0] as string,
          ],
        }),
      "repeated_edge",
    );
    expectCompilationError(
      () =>
        compileRoute(world, {
          id: "route-discontinuous",
          name: "Discontinuous",
          edgeIds: [
            "edge-a-enter",
            "edge-b-north-west",
            ...riversideGateBRouteComposition.edgeIds.slice(2),
          ],
        }),
      "discontinuity",
    );
    const duplicateGraphWorld: SiteWorld = {
      ...world,
      movementGraph: {
        ...world.movementGraph,
        edges: [...world.movementGraph.edges, world.movementGraph.edges[0]!],
      },
    };
    expectCompilationError(
      () => compileRoute(duplicateGraphWorld, riversideGateARouteComposition),
      "invalid_graph",
    );
  });

  it("rejects illegal endpoints, zero-length geometry, repeated service traversal, and unsafe turns", () => {
    const world = createRiversideWorld();
    expectCompilationError(
      () =>
        compileRoute(world, {
          id: "route-illegal-start",
          name: "Illegal start",
          edgeIds: riversideGateARouteComposition.edgeIds.slice(1),
        }),
      "illegal_start",
    );
    expectCompilationError(
      () =>
        compileRoute(world, {
          id: "route-illegal-end",
          name: "Illegal end",
          edgeIds: riversideGateARouteComposition.edgeIds.slice(0, 5),
        }),
      "illegal_end",
    );
    const zeroLengthWorld = withEdge(world, "edge-a-enter", (edge) => ({
      ...edge,
      controlPoints: [{ x: 0, z: 15_000 }],
    }));
    expectCompilationError(
      () => compileRoute(zeroLengthWorld, riversideGateARouteComposition),
      "zero_length_edge",
    );

    const serviceLoopWorld: SiteWorld = {
      ...world,
      movementGraph: {
        ...world.movementGraph,
        edges: [
          ...world.movementGraph.edges,
          {
            id: "edge-service-back-to-b-drop",
            name: "Service loop back",
            fromNodeId: "node-service",
            toNodeId: "node-b-drop",
            controlPoints: [],
            widthMm: 6_000,
            nominalSpeedMmPerSecond: 500,
            traversal: "forward",
          },
          {
            id: "edge-b-drop-service-second",
            name: "Service loop return",
            fromNodeId: "node-b-drop",
            toNodeId: "node-service",
            controlPoints: [],
            widthMm: 6_000,
            nominalSpeedMmPerSecond: 500,
            traversal: "forward",
          },
        ],
      },
    };
    expectCompilationError(
      () =>
        compileRoute(serviceLoopWorld, {
          ...riversideGateBRouteComposition,
          id: "route-repeat-service",
          edgeIds: [
            ...riversideGateBRouteComposition.edgeIds.slice(0, 4),
            "edge-service-back-to-b-drop",
            "edge-b-drop-service-second",
            ...riversideGateBRouteComposition.edgeIds.slice(4),
          ],
        }),
      "illegal_service_traversal",
    );

    const unsafeWorld = withEdge(world, "edge-a-enter", (edge) => ({
      ...edge,
      controlPoints: [
        { x: 10_000, z: 15_000 },
        { x: 0, z: 20_000 },
      ],
    }));
    expectCompilationError(
      () => compileRoute(unsafeWorld, riversideGateARouteComposition),
      "unsafe_turn",
    );
    const uTurnWorld = withEdge(world, "edge-a-enter", (edge) => ({
      ...edge,
      controlPoints: [
        { x: 10_000, z: 15_000 },
        { x: 0, z: 15_000 },
      ],
    }));
    expectCompilationError(
      () => compileRoute(uTurnWorld, riversideGateARouteComposition),
      "u_turn",
    );
  });

  it("invalidates graph alternatives against width, barriers, protected zones, crane, no-truck, and typed ground constraints", () => {
    const world = createRiversideWorld();
    expectCompilationError(
      () =>
        compileRoute(world, {
          ...riversideGateBRouteComposition,
          id: "route-narrow",
          edgeIds: riversideGateBRouteComposition.edgeIds.map((edgeId) =>
            edgeId === "edge-b-service-in" ? "edge-b-narrow-shortcut" : edgeId,
          ),
        }),
      "edge_too_narrow",
    );
    expectCompilationError(
      () =>
        compileRoute(world, {
          ...riversideGateBRouteComposition,
          id: "route-crane-shortcut",
          edgeIds: [
            ...riversideGateBRouteComposition.edgeIds.slice(0, 2),
            "edge-b-crane-shortcut",
            ...riversideGateBRouteComposition.edgeIds.slice(4),
          ],
        }),
      "crane_conflict",
    );

    const barrierWorld: SiteWorld = {
      ...world,
      barriers: world.barriers.map((barrier) =>
        barrier.id === "barrier-water-main"
          ? {
              ...barrier,
              path: {
                id: "barrier-on-gate-a-entry",
                points: [
                  { x: 7_000, z: 10_000 },
                  { x: 7_000, z: 20_000 },
                ],
              },
            }
          : barrier,
      ),
    };
    expectCompilationError(
      () => compileRoute(barrierWorld, riversideGateARouteComposition),
      "barrier_conflict",
    );

    const noTruckWorld: SiteWorld = {
      ...world,
      lockedConstraints: [
        ...world.lockedConstraints,
        {
          id: "constraint-no-truck-gate-a",
          kind: "no_truck_area",
          sourceEventId: "event-no-truck-gate-a",
          area: {
            id: "no-truck-gate-a-area",
            points: [
              { x: 8_000, z: 10_000 },
              { x: 18_000, z: 10_000 },
              { x: 18_000, z: 20_000 },
              { x: 8_000, z: 20_000 },
            ],
          },
          reason: "Temporary exclusion",
          locked: true,
        },
      ],
    };
    expectCompilationError(
      () => compileRoute(noTruckWorld, riversideGateARouteComposition),
      "no_truck_area",
    );

    const groundWorld: SiteWorld = {
      ...world,
      lockedConstraints: [
        ...world.lockedConstraints,
        {
          id: "constraint-frontage-waterlogged",
          kind: "ground_condition",
          sourceEventId: "event-frontage-waterlogged",
          groundRegionId: "ground-east-frontage",
          requiredCondition: "waterlogged",
          requiredVehicleAccess: "closed",
          locked: true,
        },
      ],
    };
    expectCompilationError(
      () => compileRoute(groundWorld, riversideGateBRouteComposition),
      "ground_condition",
    );
  });

  it("invalidates Gate B under the superintendent gate and sidewalk constraints", () => {
    const scenario = createRiversideScenario();
    const constrained = scenario.constrainedWorld;
    expect(
      resolvePlanRoute(constrained, scenario.firstProposal.plan, "route-gate-b-north-loop"),
    ).toEqual(scenario.firstProposal.plan.composedRoutes[0]);
    expect(rehearseProposal(constrained, scenario.firstProposal).status).toBe("stale");
    expectCompilationError(
      () => compileRoute(constrained, riversideGateBRouteComposition),
      "closed_gate",
    );

    const sidewalkOnlyWorld: SiteWorld = {
      ...constrained,
      gates: constrained.gates.map((gate) =>
        gate.id === "gate-b" ? { ...gate, state: "open" } : gate,
      ),
      lockedConstraints: constrained.lockedConstraints.filter(
        (constraint) => constraint.kind !== "gate_state",
      ),
    };
    expectCompilationError(
      () => compileRoute(sidewalkOnlyWorld, riversideGateBRouteComposition),
      "protected_zone",
    );
    expect(() => compileRoute(constrained, riversideGateARouteComposition)).not.toThrow();
  });
});
