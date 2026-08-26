import type { Millimetres, PointMm, PolygonMm, PolylineMm } from "./contracts.js";

function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer.`);
  }
}

export function assertPointMm(point: PointMm, label = "point"): void {
  assertInteger(point.x, `${label}.x`);
  assertInteger(point.z, `${label}.z`);
}

export function assertPolyline(polyline: PolylineMm): void {
  if (polyline.points.length < 2)
    throw new Error(`${polyline.id} must contain at least two points.`);
  polyline.points.forEach((point, index) => assertPointMm(point, `${polyline.id}[${index}]`));
}

export function assertPolygon(polygon: PolygonMm): void {
  if (polygon.points.length < 3)
    throw new Error(`${polygon.id} must contain at least three points.`);
  polygon.points.forEach((point, index) => assertPointMm(point, `${polygon.id}[${index}]`));
}

export function distanceMm(a: PointMm, b: PointMm): Millimetres {
  return Math.round(Math.hypot(a.x - b.x, a.z - b.z));
}

export function polylineLengthMm(polyline: PolylineMm): Millimetres {
  assertPolyline(polyline);
  let length = 0;
  for (let index = 1; index < polyline.points.length; index += 1) {
    const previous = polyline.points[index - 1];
    const current = polyline.points[index];
    if (previous === undefined || current === undefined) continue;
    length += distanceMm(previous, current);
  }
  return length;
}

export interface PointAlongPolyline {
  readonly point: PointMm;
  readonly segmentIndex: number;
}

export function pointAlongPolyline(
  polyline: PolylineMm,
  distance: Millimetres,
): PointAlongPolyline {
  assertPolyline(polyline);
  assertInteger(distance, "distance");
  const total = polylineLengthMm(polyline);
  const clamped = Math.min(Math.max(distance, 0), total);
  let traversed = 0;

  for (let index = 0; index < polyline.points.length - 1; index += 1) {
    const start = polyline.points[index];
    const end = polyline.points[index + 1];
    if (start === undefined || end === undefined) continue;
    const segmentLength = distanceMm(start, end);
    if (clamped <= traversed + segmentLength || index === polyline.points.length - 2) {
      if (segmentLength === 0) return { point: start, segmentIndex: index };
      const ratio = (clamped - traversed) / segmentLength;
      return {
        point: {
          x: Math.round(start.x + (end.x - start.x) * ratio),
          z: Math.round(start.z + (end.z - start.z) * ratio),
        },
        segmentIndex: index,
      };
    }
    traversed += segmentLength;
  }

  const last = polyline.points.at(-1);
  if (last === undefined) throw new Error(`${polyline.id} is empty.`);
  return { point: last, segmentIndex: Math.max(0, polyline.points.length - 2) };
}

export function distancePointToSegmentMm(
  point: PointMm,
  start: PointMm,
  end: PointMm,
): Millimetres {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  if (dx === 0 && dz === 0) return distanceMm(point, start);
  const ratio = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.z - start.z) * dz) / (dx * dx + dz * dz)),
  );
  return distanceMm(point, {
    x: Math.round(start.x + ratio * dx),
    z: Math.round(start.z + ratio * dz),
  });
}

export function distancePointToPolylineMm(point: PointMm, polyline: PolylineMm): Millimetres {
  assertPolyline(polyline);
  let minimum = Number.MAX_SAFE_INTEGER;
  for (let index = 0; index < polyline.points.length - 1; index += 1) {
    const start = polyline.points[index];
    const end = polyline.points[index + 1];
    if (start === undefined || end === undefined) continue;
    minimum = Math.min(minimum, distancePointToSegmentMm(point, start, end));
  }
  return minimum;
}

export function pointInPolygon(point: PointMm, polygon: PolygonMm): boolean {
  assertPolygon(polygon);
  let inside = false;
  for (
    let currentIndex = 0, previousIndex = polygon.points.length - 1;
    currentIndex < polygon.points.length;
    previousIndex = currentIndex, currentIndex += 1
  ) {
    const current = polygon.points[currentIndex];
    const previous = polygon.points[previousIndex];
    if (current === undefined || previous === undefined) continue;
    if (distancePointToSegmentMm(point, previous, current) === 0) return true;
    const crosses =
      current.z > point.z !== previous.z > point.z &&
      point.x <
        ((previous.x - current.x) * (point.z - current.z)) / (previous.z - current.z) + current.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function polygonCentroid(polygon: PolygonMm): PointMm {
  assertPolygon(polygon);
  const sum = polygon.points.reduce(
    (result, point) => ({ x: result.x + point.x, z: result.z + point.z }),
    { x: 0, z: 0 },
  );
  return {
    x: Math.round(sum.x / polygon.points.length),
    z: Math.round(sum.z / polygon.points.length),
  };
}
