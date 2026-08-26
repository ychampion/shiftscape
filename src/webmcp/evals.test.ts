import { describe, expect, it } from "vitest";

import evalCasesJson from "../../evals/shiftscape.json";
import { SHIFT_TOOL_METADATA, SHIFT_TOOL_NAMES } from "./register-shift-tools";

interface ExpectedCall {
  readonly functionName: string;
  readonly arguments: object;
  readonly mockOutput: object;
  readonly result: object;
}

interface EvalCase {
  readonly name: string;
  readonly messages: readonly {
    readonly role: "user";
    readonly type: "message";
    readonly content: string;
  }[];
  readonly expectedCall: readonly ExpectedCall[];
}

const evalCases = evalCasesJson as readonly EvalCase[];

describe("WebMCP evaluation dataset", () => {
  it("covers every registered tool without inventing an approval tool", () => {
    const selectedTools = new Set(
      evalCases.flatMap((testCase) =>
        testCase.expectedCall.map((expected) => expected.functionName),
      ),
    );

    expect(selectedTools).toEqual(new Set(SHIFT_TOOL_NAMES));
    expect(selectedTools.has("approve_shift_plan")).toBe(false);
    expect(Object.keys(SHIFT_TOOL_METADATA)).toEqual(SHIFT_TOOL_NAMES);
  });

  it("uses unique named prompts, explicit tool results, and context-first call chains", () => {
    expect(new Set(evalCases.map((testCase) => testCase.name)).size).toBe(evalCases.length);

    for (const testCase of evalCases) {
      expect(testCase.messages).toHaveLength(1);
      expect(testCase.messages[0]?.content.trim().length).toBeGreaterThan(20);
      expect(testCase.expectedCall.length).toBeGreaterThan(0);

      for (const expected of testCase.expectedCall) {
        expect(expected.mockOutput, `${testCase.name}: ${expected.functionName}`).toBeDefined();
        expect(expected.result, `${testCase.name}: ${expected.functionName}`).toBeDefined();
      }

      if (testCase.expectedCall.length > 1) {
        expect(testCase.expectedCall[0]?.functionName, testCase.name).toBe("read_shift_context");
      }
    }
  });

  it("models an exact stale rejection followed by both Dock 3 repairs", () => {
    const staleCase = evalCases.find((testCase) => testCase.name.includes("plan-stale"));
    expect(staleCase).toBeDefined();
    expect(staleCase?.expectedCall.map((call) => call.functionName)).toEqual([
      "read_shift_context",
      "request_shift_approval",
      "read_shift_context",
      "revise_shift_plan",
    ]);

    const rejectedRequest = staleCase?.expectedCall[1]?.mockOutput as {
      readonly error?: { readonly code?: string };
    };
    expect(rejectedRequest.error?.code).toBe("plan_stale");

    const repair = staleCase?.expectedCall[3]?.arguments as {
      readonly expected_world_revision?: number;
      readonly expected_plan_revision?: number;
      readonly changes?: readonly {
        readonly task?: { readonly task_id?: string; readonly zone_id?: string };
      }[];
    };
    expect(repair.expected_world_revision).toBe(2);
    expect(repair.expected_plan_revision).toBe(3);
    expect(repair.changes).toHaveLength(2);
    expect(repair.changes?.map((change) => change.task?.task_id)).toEqual([
      "stage-dock-3",
      "dispatch-dock-3",
    ]);
    expect(repair.changes?.every((change) => change.task?.zone_id === "dock-5")).toBe(true);
  });
});
