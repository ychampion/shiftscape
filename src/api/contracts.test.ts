import { describe, expect, expectTypeOf, it } from "vitest";

import type { PlanAssessment as DomainPlanAssessment } from "../domain/engine";
import type { ProtectedTaskObligation as DomainProtectedTaskObligation } from "../domain/protected-obligations";
import type {
  ActivityEntry as DomainActivityEntry,
  ApprovalArtifact as DomainApprovalArtifact,
  ApprovalRequest as DomainApprovalRequest,
  Briefing as DomainBriefing,
  Conflict as DomainConflict,
  ConflictCode as DomainConflictCode,
  PlanRevision as DomainPlanRevision,
  RehearsalArtifact as DomainRehearsalArtifact,
  RehearsalPolicy as DomainRehearsalPolicy,
  WorldRevision as DomainWorldRevision,
} from "../domain/schemas";

import {
  isRoomContextResponse,
  isShiftApiResponse,
  ShiftApiResponseError,
  unwrapRoomContext,
  unwrapShiftApiResponse,
  type RoomContext,
  type RehearsalArtifact,
  type RehearsalPolicy,
  type ShiftActivityEntry,
  type ShiftActivityType,
  type ShiftApprovalArtifact,
  type ShiftApprovalRequest,
  type ShiftApprovedBriefing,
  type ShiftConflict,
  type ShiftConflictCode,
  type ShiftPlanAssessment,
  type ShiftPlanRevision,
  type ShiftProtectedTaskObligation,
  type ShiftWorldRevision,
} from "./contracts";

type SnakeCase<Text extends string> = Text extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${SnakeCase<Tail>}`
  : Text;

type SnakeCaseProjection<Value> = Value extends readonly (infer Item)[]
  ? readonly SnakeCaseProjection<Item>[]
  : Value extends object
    ? {
        readonly [
          Key in keyof Value as Key extends string ? SnakeCase<Key> : Key
        ]: SnakeCaseProjection<Value[Key]>;
      }
    : Value;

const context: RoomContext = {
  ok: true,
  room_id: "cedar-point",
  world_revision: 1,
  plan_revision: 2,
  plan_world_revision: 1,
  plan_digest: "a".repeat(64),
  assessment: {
    status: "rehearsal_required",
    world_revision: 1,
    plan_revision: 2,
    plan_world_revision: 1,
    conflicts: [],
    rehearsal_failure_reason: "missing",
  },
  rehearsal_policy: {
    id: "cedar-point-baseline-policy",
    version: 1,
    scenario: {
      id: "cedar-point-baseline",
      name: "Cedar Point no-disruption baseline",
      disruptions: [],
    },
    seed: 20_260_915,
  },
};

describe("Shift API response contracts", () => {
  it("stays structurally aligned with the domain's snake_case projection", () => {
    expectTypeOf<ShiftWorldRevision>().toMatchTypeOf<SnakeCaseProjection<DomainWorldRevision>>();
    expectTypeOf<ShiftPlanRevision>().toMatchTypeOf<SnakeCaseProjection<DomainPlanRevision>>();
    expectTypeOf<ShiftConflict>().toMatchTypeOf<SnakeCaseProjection<DomainConflict>>();
    expectTypeOf<RehearsalPolicy>().toMatchTypeOf<SnakeCaseProjection<DomainRehearsalPolicy>>();
    expectTypeOf<RehearsalArtifact>().toMatchTypeOf<SnakeCaseProjection<DomainRehearsalArtifact>>();
    expectTypeOf<ShiftActivityEntry>().toMatchTypeOf<SnakeCaseProjection<DomainActivityEntry>>();
    expectTypeOf<ShiftApprovalRequest>().toMatchTypeOf<
      SnakeCaseProjection<DomainApprovalRequest>
    >();
    expectTypeOf<ShiftApprovalArtifact>().toMatchTypeOf<
      SnakeCaseProjection<DomainApprovalArtifact>
    >();
    expectTypeOf<ShiftPlanAssessment>().toMatchTypeOf<SnakeCaseProjection<DomainPlanAssessment>>();
    expectTypeOf<ShiftProtectedTaskObligation>().toMatchTypeOf<
      SnakeCaseProjection<DomainProtectedTaskObligation>
    >();
    expectTypeOf<ShiftApprovedBriefing>().toMatchTypeOf<SnakeCaseProjection<DomainBriefing>>();
    expectTypeOf<ShiftConflictCode>().toEqualTypeOf<DomainConflictCode>();
    expectTypeOf<ShiftActivityType>().toEqualTypeOf<DomainActivityEntry["type"]>();
  });

  it("accepts the lightweight room-context shape and unwraps it", () => {
    expect(isRoomContextResponse(context)).toBe(true);
    expect(unwrapRoomContext(context)).toBe(context);
  });

  it("unwraps mutation results and preserves typed failures", () => {
    const success = {
      ok: true as const,
      operation_id: "operation-0001",
      result: { restored_as_revision: 3 },
      context,
    };
    expect(isShiftApiResponse(success)).toBe(true);
    expect(unwrapShiftApiResponse(success)).toEqual({ restored_as_revision: 3 });

    const failure = {
      ok: false as const,
      error: { code: "revision_conflict" },
    };
    expect(() => unwrapRoomContext(failure)).toThrow(ShiftApiResponseError);
  });

  it("rejects partial success objects instead of encouraging client casts", () => {
    expect(isRoomContextResponse({ ok: true })).toBe(false);
    expect(isShiftApiResponse({ ok: true, operation_id: "operation-0001" })).toBe(false);
  });
});
