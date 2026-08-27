import { describe, expect, it } from "vitest";

import {
  actorPositionAtMinute,
  clusterVisibleConflicts,
  fitOrthographicZoom,
  minuteLabel,
  pointAlongRoute,
} from "./site-geometry";
import type { SiteConflict, SiteRoute } from "./spatial-workspace.types";

function conflict(
  id: string,
  position: readonly [number, number],
  layer: SiteConflict["layer"],
  startMinute: number,
  severity: SiteConflict["severity"] = "critical",
): SiteConflict {
  return {
    id,
    label: `Conflict ${id}`,
    hazardKind: "worker_vehicle_proximity",
    position,
    severity,
    startMinute,
    endMinute: startMinute + 2,
    involvedObjectIds: [id],
    rawEventIds: [`raw-${id}`],
    peakEventId: `raw-${id}`,
    eventCount: 1,
    exposureSeconds: 121,
    spanSeconds: 121,
    layer,
  };
}

describe("spatial presentation geometry", () => {
  it("moves an actor deterministically across each route segment", () => {
    const route: SiteRoute = {
      id: "route",
      label: "Test route",
      kind: "truck",
      layer: "live",
      points: [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
      startMinute: 330,
      endMinute: 350,
    };

    expect(pointAlongRoute(route.points, 0.25).position).toEqual([5, 0]);
    expect(actorPositionAtMinute(route, 345)?.position).toEqual([10, 5]);
  });

  it("formats shift time without leaking elapsed-minute notation", () => {
    expect(minuteLabel(330)).toBe("5:30 AM");
    expect(minuteLabel(785)).toBe("1:05 PM");
  });

  it("clusters semantic hazard episodes without dropping their raw-evidence references", () => {
    const conflicts = [
      conflict("baseline-1", [1, 1], "baseline", 330),
      conflict("baseline-2", [1.4, 1.2], "baseline", 331, "warning"),
      conflict("baseline-3", [1.7, 1.1], "baseline", 350),
      conflict("proposal-1", [1.2, 1.1], "proposal", 330, "warning"),
      conflict("live-1", [12, 12], "live", 330),
    ];

    const clusters = clusterVisibleConflicts(conflicts, 331, "compare", "baseline-2");

    expect(clusters).toHaveLength(2);
    expect(clusters.flatMap((cluster) => cluster.conflicts)).toHaveLength(4);
    expect(
      clusters.flatMap((cluster) => cluster.conflicts.flatMap((item) => item.rawEventIds)),
    ).toEqual(expect.arrayContaining(["raw-baseline-1", "raw-baseline-2", "raw-baseline-3"]));
    expect(clusters.find((cluster) => cluster.primary.id === "baseline-2")).toMatchObject({
      activeCount: 2,
      criticalCount: 2,
    });
    expect(
      clusters.flatMap((cluster) => cluster.conflicts).some((item) => item.id === "live-1"),
    ).toBe(false);
  });

  it("fits the full canonical boundary inside a desktop orthographic viewport", () => {
    const boundary = [
      [-28, -21.25],
      [28, -21.25],
      [28, 21.25],
      [-28, 21.25],
    ] as const;

    const desktopZoom = fitOrthographicZoom(
      boundary,
      { width: 1_040, height: 720 },
      [29, 34, 37],
      [0, 0],
    );
    const narrowZoom = fitOrthographicZoom(
      boundary,
      { width: 375, height: 560 },
      [29, 34, 37],
      [0, 0],
    );

    expect(desktopZoom).toBeGreaterThan(10);
    expect(desktopZoom).toBeLessThan(20);
    expect(narrowZoom).toBeLessThan(desktopZoom);
  });
});
