import { describe, expect, it } from "vitest";

import {
  distancePointToPolylineMm,
  pointAlongPolyline,
  pointInPolygon,
  polylineLengthMm,
} from "./index.js";

describe("integer-millimetre geometry", () => {
  const route = {
    id: "right-angle",
    points: [
      { x: 0, z: 0 },
      { x: 3_000, z: 0 },
      { x: 3_000, z: 4_000 },
    ],
  } as const;

  it("measures and interpolates a real polyline", () => {
    expect(polylineLengthMm(route)).toBe(7_000);
    expect(pointAlongPolyline(route, 5_000)).toEqual({
      point: { x: 3_000, z: 2_000 },
      segmentIndex: 1,
    });
    expect(distancePointToPolylineMm({ x: 1_500, z: 2_000 }, route)).toBe(1_500);
  });

  it("treats polygon edges as occupied", () => {
    const polygon = {
      id: "square",
      points: [
        { x: 0, z: 0 },
        { x: 10_000, z: 0 },
        { x: 10_000, z: 10_000 },
        { x: 0, z: 10_000 },
      ],
    } as const;
    expect(pointInPolygon({ x: 4_000, z: 5_000 }, polygon)).toBe(true);
    expect(pointInPolygon({ x: 10_000, z: 5_000 }, polygon)).toBe(true);
    expect(pointInPolygon({ x: 12_000, z: 5_000 }, polygon)).toBe(false);
  });
});
