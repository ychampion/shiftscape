import { describe, expect, it } from "vitest";

import type { SimulationEvent, SimulationEventKind } from "./contracts.js";
import { groupHazardEpisodes } from "./hazard-episodes.js";

interface EventInput {
  readonly id: string;
  readonly startSecond: number;
  readonly endSecond?: number;
  readonly kind?: SimulationEventKind;
  readonly severity?: SimulationEvent["severity"];
  readonly entityIds?: readonly string[];
  readonly focus?: SimulationEvent["focus"];
  readonly message?: string;
  readonly minimumClearanceMm?: number;
}

function event(input: EventInput): SimulationEvent {
  const endSecond = input.endSecond ?? input.startSecond;
  return {
    id: input.id,
    kind: input.kind ?? "worker_vehicle_proximity",
    severity: input.severity ?? "warning",
    startSecond: input.startSecond,
    endSecond,
    durationSeconds: endSecond - input.startSecond + 1,
    entityIds: input.entityIds ?? ["truck-1", "worker-1"],
    focus: input.focus ?? { x: input.startSecond, z: 0 },
    message: input.message ?? `Event ${input.id}`,
    ...(input.minimumClearanceMm === undefined
      ? {}
      : { minimumClearanceMm: input.minimumClearanceMm }),
  };
}

describe("semantic hazard episode grouping", () => {
  it("merges severity transitions across exactly five uncovered seconds", () => {
    const episodes = groupHazardEpisodes([
      event({
        id: "warning-first",
        startSecond: 10,
        endSecond: 12,
        entityIds: ["worker-1", "truck-1"],
      }),
      event({
        id: "critical-after-gap",
        startSecond: 18,
        endSecond: 19,
        severity: "critical",
        entityIds: ["truck-1", "worker-1"],
      }),
      event({
        id: "warning-after-six-uncovered",
        startSecond: 26,
        entityIds: ["worker-1", "truck-1"],
      }),
    ]);

    expect(episodes).toHaveLength(2);
    expect(episodes[0]).toMatchObject({
      severity: "critical",
      startSecond: 10,
      endSecond: 19,
      spanSeconds: 10,
      exposureSeconds: 5,
      entityIds: ["truck-1", "worker-1"],
      memberEventIds: ["warning-first", "critical-after-gap"],
    });
    expect(episodes[1]?.memberEventIds).toEqual(["warning-after-six-uncovered"]);
  });

  it("never merges different kinds or exact entity sets", () => {
    const episodes = groupHazardEpisodes([
      event({
        id: "same-set-a",
        startSecond: 0,
        kind: "barrier_conflict",
        entityIds: ["truck-1", "barrier-1"],
      }),
      event({
        id: "same-set-b",
        startSecond: 2,
        kind: "barrier_conflict",
        entityIds: ["barrier-1", "truck-1"],
      }),
      event({
        id: "different-set",
        startSecond: 1,
        kind: "barrier_conflict",
        entityIds: ["truck-1", "barrier-1", "worker-1"],
      }),
      event({
        id: "different-kind",
        startSecond: 1,
        kind: "worker_vehicle_proximity",
        entityIds: ["truck-1", "barrier-1"],
      }),
    ]);

    expect(episodes).toHaveLength(3);
    expect(episodes.map((episode) => episode.memberEventIds)).toEqual([
      ["same-set-a", "same-set-b"],
      ["different-set"],
      ["different-kind"],
    ]);
  });

  it("reports interval-union exposure separately from inclusive span", () => {
    const [episode] = groupHazardEpisodes([
      event({ id: "overlap-a", startSecond: 0, endSecond: 4 }),
      event({ id: "overlap-b", startSecond: 3, endSecond: 7 }),
      event({ id: "after-gap", startSecond: 10 }),
    ]);

    expect(episode).toMatchObject({
      startSecond: 0,
      endSecond: 10,
      spanSeconds: 11,
      exposureSeconds: 9,
    });
  });

  it("selects a deterministic peak and derives presentation fields from it", () => {
    const [episode] = groupHazardEpisodes([
      event({
        id: "warning-smallest-clearance",
        startSecond: 0,
        minimumClearanceMm: -50,
      }),
      event({ id: "critical-no-clearance", startSecond: 1, severity: "critical" }),
      event({
        id: "critical-large-clearance",
        startSecond: 2,
        severity: "critical",
        minimumClearanceMm: 100,
      }),
      event({
        id: "critical-z",
        startSecond: 3,
        severity: "critical",
        minimumClearanceMm: 25,
        focus: { x: 3, z: 30 },
        message: "Later lexical peak",
      }),
      event({
        id: "critical-a",
        startSecond: 3,
        severity: "critical",
        minimumClearanceMm: 25,
        focus: { x: 3, z: 31 },
        message: "Selected peak",
      }),
      event({
        id: "critical-00-later",
        startSecond: 4,
        severity: "critical",
        minimumClearanceMm: 25,
      }),
    ]);

    expect(episode).toMatchObject({
      severity: "critical",
      peakEventId: "critical-a",
      focus: { x: 3, z: 31 },
      message: "Selected peak",
      minimumClearanceMm: -50,
    });
  });

  it("is stable across input ordering, emits valid compact IDs, and leaves inputs untouched", () => {
    const longEntityA = `entity-${"a".repeat(80)}`;
    const longEntityB = `entity-${"b".repeat(80)}`;
    const rawEvents = [
      event({
        id: "late",
        startSecond: 30,
        entityIds: [longEntityB, longEntityA],
      }),
      event({
        id: "vehicle",
        startSecond: 10,
        kind: "vehicle_vehicle_proximity",
        entityIds: ["truck-2", "truck-1"],
      }),
      event({
        id: "gate",
        startSecond: 10,
        kind: "gate_blocked",
        entityIds: ["gate-1", "truck-1"],
      }),
    ];
    const snapshot = structuredClone(rawEvents);

    const grouped = groupHazardEpisodes(rawEvents);
    const regrouped = groupHazardEpisodes([...rawEvents].reverse());

    expect(grouped).toEqual(regrouped);
    expect(grouped.map((episode) => episode.kind)).toEqual([
      "gate_blocked",
      "vehicle_vehicle_proximity",
      "worker_vehicle_proximity",
    ]);
    expect(grouped.every((episode) => episode.id.length <= 96)).toBe(true);
    expect(grouped.every((episode) => /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(episode.id))).toBe(true);
    expect(grouped.flatMap((episode) => episode.memberEventIds)).toHaveLength(rawEvents.length);
    expect(rawEvents).toEqual(snapshot);
  });
});
