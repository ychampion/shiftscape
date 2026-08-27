import type { PointMm, SimulationEvent, SimulationEventKind } from "./contracts.js";

const MAX_UNCOVERED_GAP_SECONDS = 5;

export interface HazardEpisode {
  readonly id: string;
  readonly kind: SimulationEventKind;
  readonly severity: "warning" | "critical";
  readonly startSecond: number;
  readonly endSecond: number;
  /** Inclusive wall-clock span, including uncovered seconds between members. */
  readonly spanSeconds: number;
  /** Union of the member intervals, excluding overlaps and uncovered gaps. */
  readonly exposureSeconds: number;
  readonly entityIds: readonly string[];
  readonly memberEventIds: readonly string[];
  readonly peakEventId: string;
  readonly focus: PointMm;
  readonly message: string;
  readonly minimumClearanceMm?: number;
}

interface IndexedEvent {
  readonly event: SimulationEvent;
  readonly inputIndex: number;
  readonly entityIds: readonly string[];
  readonly semanticKey: string;
}

interface MutableHazardEpisode {
  readonly semanticKey: string;
  readonly kind: SimulationEventKind;
  readonly entityIds: readonly string[];
  readonly members: IndexedEvent[];
  readonly startSecond: number;
  endSecond: number;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareIndexedEvents(left: IndexedEvent, right: IndexedEvent): number {
  return (
    left.event.startSecond - right.event.startSecond ||
    compareText(left.event.kind, right.event.kind) ||
    compareText(left.event.id, right.event.id)
  );
}

function canonicalEntityIds(event: SimulationEvent): readonly string[] {
  return [...event.entityIds].sort(compareText);
}

function semanticKey(kind: SimulationEventKind, entityIds: readonly string[]): string {
  return JSON.stringify([kind, entityIds]);
}

function hashKey(value: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

function stableEpisodeId(episode: MutableHazardEpisode): string {
  return `hazard:${episode.kind}:${hashKey(episode.semanticKey)}:${episode.startSecond}`;
}

function comparePeakEvents(left: SimulationEvent, right: SimulationEvent): number {
  const severityDifference =
    (left.severity === "critical" ? 0 : 1) - (right.severity === "critical" ? 0 : 1);
  if (severityDifference !== 0) return severityDifference;

  const leftHasClearance = left.minimumClearanceMm !== undefined;
  const rightHasClearance = right.minimumClearanceMm !== undefined;
  if (leftHasClearance !== rightHasClearance) return leftHasClearance ? -1 : 1;
  if (left.minimumClearanceMm !== undefined && right.minimumClearanceMm !== undefined) {
    const clearanceDifference = left.minimumClearanceMm - right.minimumClearanceMm;
    if (clearanceDifference !== 0) return clearanceDifference;
  }

  return left.startSecond - right.startSecond || compareText(left.id, right.id);
}

function exposureSeconds(members: readonly IndexedEvent[]): number {
  const first = members[0];
  if (first === undefined) throw new Error("A hazard episode must contain at least one event.");

  let intervalStart = first.event.startSecond;
  let intervalEnd = first.event.endSecond;
  let exposure = 0;

  for (const member of members.slice(1)) {
    const event = member.event;
    if (event.startSecond > intervalEnd + 1) {
      exposure += intervalEnd - intervalStart + 1;
      intervalStart = event.startSecond;
      intervalEnd = event.endSecond;
      continue;
    }
    intervalEnd = Math.max(intervalEnd, event.endSecond);
  }

  return exposure + intervalEnd - intervalStart + 1;
}

function freezeEpisode(episode: MutableHazardEpisode): HazardEpisode {
  const events = episode.members.map((member) => member.event);
  const peak = [...events].sort(comparePeakEvents)[0];
  if (peak === undefined) throw new Error("A hazard episode must contain at least one event.");

  const clearances = events.flatMap((event) =>
    event.minimumClearanceMm === undefined ? [] : [event.minimumClearanceMm],
  );
  const minimumClearanceMm = clearances.length === 0 ? undefined : Math.min(...clearances);

  return {
    id: stableEpisodeId(episode),
    kind: episode.kind,
    severity: events.some((event) => event.severity === "critical") ? "critical" : "warning",
    startSecond: episode.startSecond,
    endSecond: episode.endSecond,
    spanSeconds: episode.endSecond - episode.startSecond + 1,
    exposureSeconds: exposureSeconds(episode.members),
    entityIds: [...episode.entityIds],
    memberEventIds: events.map((event) => event.id),
    peakEventId: peak.id,
    focus: { ...peak.focus },
    message: peak.message,
    ...(minimumClearanceMm === undefined ? {} : { minimumClearanceMm }),
  };
}

function assertEveryEventAssignedOnce(
  assignments: readonly number[],
  episodes: readonly MutableHazardEpisode[],
): void {
  const assignedMemberCount = episodes.reduce(
    (total, episode) => total + episode.members.length,
    0,
  );
  if (
    assignedMemberCount !== assignments.length ||
    assignments.some((assignmentCount) => assignmentCount !== 1)
  ) {
    throw new Error("Hazard grouping must assign every simulation event exactly once.");
  }
}

/**
 * Groups raw simulator events by hazard meaning while retaining temporal gaps
 * of at most five uncovered seconds inside one episode.
 */
export function groupHazardEpisodes(events: readonly SimulationEvent[]): readonly HazardEpisode[] {
  const orderedEvents = events
    .map((event, inputIndex): IndexedEvent => {
      const entityIds = canonicalEntityIds(event);
      return {
        event,
        inputIndex,
        entityIds,
        semanticKey: semanticKey(event.kind, entityIds),
      };
    })
    .sort(compareIndexedEvents);

  const episodes: MutableHazardEpisode[] = [];
  const latestEpisodeByKey = new Map<string, MutableHazardEpisode>();
  const assignments = events.map(() => 0);

  for (const indexedEvent of orderedEvents) {
    const current = latestEpisodeByKey.get(indexedEvent.semanticKey);
    const uncoveredGap =
      current === undefined
        ? Number.POSITIVE_INFINITY
        : indexedEvent.event.startSecond - current.endSecond - 1;

    if (current !== undefined && uncoveredGap <= MAX_UNCOVERED_GAP_SECONDS) {
      current.members.push(indexedEvent);
      current.endSecond = Math.max(current.endSecond, indexedEvent.event.endSecond);
    } else {
      const episode: MutableHazardEpisode = {
        semanticKey: indexedEvent.semanticKey,
        kind: indexedEvent.event.kind,
        entityIds: indexedEvent.entityIds,
        members: [indexedEvent],
        startSecond: indexedEvent.event.startSecond,
        endSecond: indexedEvent.event.endSecond,
      };
      latestEpisodeByKey.set(indexedEvent.semanticKey, episode);
      episodes.push(episode);
    }

    const previousAssignmentCount = assignments[indexedEvent.inputIndex];
    if (previousAssignmentCount === undefined) {
      throw new Error("Hazard grouping encountered an unknown simulation event.");
    }
    assignments[indexedEvent.inputIndex] = previousAssignmentCount + 1;
  }

  assertEveryEventAssignedOnce(assignments, episodes);

  return episodes
    .map(freezeEpisode)
    .sort(
      (left, right) =>
        left.startSecond - right.startSecond ||
        compareText(left.kind, right.kind) ||
        compareText(left.id, right.id),
    );
}
