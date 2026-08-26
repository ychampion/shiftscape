import type { SiteCoordinate, SiteRoute } from "./spatial-workspace.types";

export interface PositionedRouteActor {
  position: SiteCoordinate;
  heading: number;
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
