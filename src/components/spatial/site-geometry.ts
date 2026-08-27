import type {
  SiteConflict,
  SiteCoordinate,
  SiteRoute,
  SiteViewMode,
} from "./spatial-workspace.types";

export interface PositionedRouteActor {
  position: SiteCoordinate;
  heading: number;
}

export interface SiteConflictCluster {
  id: string;
  position: SiteCoordinate;
  conflicts: readonly SiteConflict[];
  primary: SiteConflict;
  activeCount: number;
  criticalCount: number;
  resolved: boolean;
}

interface Vector3Tuple {
  x: number;
  y: number;
  z: number;
}

function segmentLength(from: SiteCoordinate, to: SiteCoordinate): number {
  return Math.hypot(to[0] - from[0], to[1] - from[1]);
}

export function pointAlongRoute(
  points: readonly SiteCoordinate[],
  progress: number,
): PositionedRouteActor {
  const first = points[0] ?? ([0, 0] as const);
  const second = points[1] ?? first;

  if (points.length < 2) {
    return {
      position: first,
      heading: Math.atan2(second[0] - first[0], second[1] - first[1]),
    };
  }

  const lengths = points
    .slice(1)
    .map((point, index) => segmentLength(points[index] ?? first, point));
  const totalLength = lengths.reduce((total, length) => total + length, 0);
  let remaining = Math.min(1, Math.max(0, progress)) * totalLength;

  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index] ?? 0;
    const from = points[index] ?? first;
    const to = points[index + 1] ?? from;

    if (remaining <= length || index === lengths.length - 1) {
      const localProgress = length === 0 ? 0 : remaining / length;
      return {
        position: [
          from[0] + (to[0] - from[0]) * localProgress,
          from[1] + (to[1] - from[1]) * localProgress,
        ],
        heading: Math.atan2(to[0] - from[0], to[1] - from[1]),
      };
    }

    remaining -= length;
  }

  return { position: first, heading: 0 };
}

export function actorPositionAtMinute(
  route: SiteRoute | undefined,
  minute: number,
  actorStartMinute?: number,
  actorEndMinute?: number,
): PositionedRouteActor | undefined {
  if (!route || route.points.length === 0) {
    return undefined;
  }

  const startMinute = actorStartMinute ?? route.startMinute ?? minute;
  const endMinute = actorEndMinute ?? route.endMinute ?? startMinute + 1;
  const duration = Math.max(1, endMinute - startMinute);
  return pointAlongRoute(route.points, (minute - startMinute) / duration);
}

export function minuteLabel(minute: number): string {
  const wrapped = ((Math.round(minute) % 1440) + 1440) % 1440;
  const hour = Math.floor(wrapped / 60);
  const minutes = wrapped % 60;
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minutes.toString().padStart(2, "0")} ${suffix}`;
}

export function conflictIsVisible(conflict: SiteConflict, viewMode: SiteViewMode): boolean {
  if (viewMode === "compare") {
    return conflict.layer === "baseline" || conflict.layer === "proposal";
  }
  return conflict.layer === viewMode;
}

function conflictPriority(
  conflict: SiteConflict,
  currentMinute: number,
  selectedObjectId: string | undefined,
): number {
  if (conflict.id === selectedObjectId) return 0;
  const active = currentMinute >= conflict.startMinute && currentMinute <= conflict.endMinute;
  if (active && conflict.severity === "critical") return 1;
  if (active) return 2;
  if (conflict.severity === "critical") return 3;
  return 4;
}

/**
 * Collapse semantic hazard episodes into spatial heat cells for the canvas.
 * Every source episode remains on the cluster and in the accessible DOM index;
 * its raw evidence interval IDs remain attached for forensic inspection.
 */
export function clusterVisibleConflicts(
  conflicts: readonly SiteConflict[],
  currentMinute: number,
  viewMode: SiteViewMode,
  selectedObjectId?: string | undefined,
  cellSize = 2.5,
): readonly SiteConflictCluster[] {
  const cells: Array<{ layer: SiteConflict["layer"]; conflicts: SiteConflict[] }> = [];
  const visibleConflicts = conflicts
    .filter((item) => conflictIsVisible(item, viewMode))
    .sort(
      (left, right) =>
        left.layer.localeCompare(right.layer) ||
        left.position[0] - right.position[0] ||
        left.position[1] - right.position[1] ||
        left.id.localeCompare(right.id),
    );
  for (const conflict of visibleConflicts) {
    const cell = cells.find((candidate) => {
      if (candidate.layer !== conflict.layer) return false;
      const center: SiteCoordinate = [
        candidate.conflicts.reduce((total, item) => total + item.position[0], 0) /
          candidate.conflicts.length,
        candidate.conflicts.reduce((total, item) => total + item.position[1], 0) /
          candidate.conflicts.length,
      ];
      return (
        Math.hypot(center[0] - conflict.position[0], center[1] - conflict.position[1]) <= cellSize
      );
    });
    if (cell) cell.conflicts.push(conflict);
    else cells.push({ layer: conflict.layer, conflicts: [conflict] });
  }

  const clusters: SiteConflictCluster[] = [];
  for (const [index, cell] of cells.entries()) {
    const cellConflicts = cell.conflicts;
    const ordered = [...cellConflicts].sort(
      (left, right) =>
        conflictPriority(left, currentMinute, selectedObjectId) -
          conflictPriority(right, currentMinute, selectedObjectId) ||
        left.startMinute - right.startMinute ||
        left.id.localeCompare(right.id),
    );
    const primary = ordered[0];
    if (!primary) continue;
    const activeCount = cellConflicts.filter(
      (conflict) => currentMinute >= conflict.startMinute && currentMinute <= conflict.endMinute,
    ).length;
    clusters.push({
      id: `${cell.layer}:${index}`,
      position: [
        cellConflicts.reduce((total, conflict) => total + conflict.position[0], 0) /
          cellConflicts.length,
        cellConflicts.reduce((total, conflict) => total + conflict.position[1], 0) /
          cellConflicts.length,
      ],
      conflicts: cellConflicts,
      primary,
      activeCount,
      criticalCount: cellConflicts.filter((conflict) => conflict.severity === "critical").length,
      resolved: cellConflicts.every((conflict) => conflict.resolvedInProposal),
    });
  }
  return clusters.sort(
    (left, right) =>
      right.activeCount - left.activeCount ||
      right.criticalCount - left.criticalCount ||
      left.id.localeCompare(right.id),
  );
}

function subtract(left: Vector3Tuple, right: Vector3Tuple): Vector3Tuple {
  return { x: left.x - right.x, y: left.y - right.y, z: left.z - right.z };
}

function cross(left: Vector3Tuple, right: Vector3Tuple): Vector3Tuple {
  return {
    x: left.y * right.z - left.z * right.y,
    y: left.z * right.x - left.x * right.z,
    z: left.x * right.y - left.y * right.x,
  };
}

function normalise(vector: Vector3Tuple): Vector3Tuple {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function dot(left: Vector3Tuple, right: Vector3Tuple): number {
  return left.x * right.x + left.y * right.y + left.z * right.z;
}

/** Calculate the orthographic pixels-per-world-unit zoom needed to contain the canonical site. */
export function fitOrthographicZoom(
  boundary: readonly SiteCoordinate[],
  viewport: { width: number; height: number },
  cameraPosition: readonly [number, number, number],
  target: SiteCoordinate,
  maximumSceneHeight = 8,
  padding = 1.16,
): number {
  if (boundary.length === 0 || viewport.width <= 0 || viewport.height <= 0) return 12;
  const camera = { x: cameraPosition[0], y: cameraPosition[1], z: cameraPosition[2] };
  const target3 = { x: target[0], y: 0, z: target[1] };
  const direction = normalise(subtract(target3, camera));
  const right = normalise(cross(direction, { x: 0, y: 1, z: 0 }));
  const up = normalise(cross(right, direction));
  const projected = boundary.flatMap(([x, z]) =>
    [0, maximumSceneHeight].map((y) => {
      const relative = subtract({ x, y, z }, target3);
      return { x: dot(relative, right), y: dot(relative, up) };
    }),
  );
  const xs = projected.map((point) => point.x);
  const ys = projected.map((point) => point.y);
  const spanX = Math.max(1, Math.max(...xs) - Math.min(...xs));
  const spanY = Math.max(1, Math.max(...ys) - Math.min(...ys));
  return Math.max(
    4,
    Math.min(32, viewport.width / (spanX * padding), viewport.height / (spanY * padding)),
  );
}
