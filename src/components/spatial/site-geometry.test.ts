import { describe, expect, it } from "vitest";

import { actorPositionAtMinute, minuteLabel, pointAlongRoute } from "./site-geometry";
import type { SiteRoute } from "./spatial-workspace.types";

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
});
