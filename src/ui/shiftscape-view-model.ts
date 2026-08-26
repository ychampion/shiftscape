export type WorkspaceView = "rehearsal" | "briefing" | "activity";

export type RehearsalState = "not-run" | "conflict" | "ready";

export type ApprovalState = "awaiting" | "rejected-stale" | "approved";

export type ActorKind = "agent" | "human" | "signal" | "system";

export interface ActivityEntry {
  id: string;
  time: string;
  actor: string;
  actorKind: ActorKind;
  description: string;
}

export interface TimelineEntry {
  id: string;
  time: string;
  title: string;
  detail: string;
  owner: string;
  state: "standard" | "conflict" | "resolved" | "redline";
  previousTitle?: string;
  previousDetail?: string;
}

export interface ShiftscapeViewModel {
  view: WorkspaceView;
  shift: {
    facility: string;
    label: string;
    date: string;
    window: string;
    lead: string;
  };
  conditions: {
    currentSnapshot: "S18" | "S19";
    dock3: "open" | "closed";
  };
  plan: {
    revision: "R04" | "R05";
    basedOnSnapshot: "S18" | "S19";
    rehearsal: RehearsalState;
    forkliftConflictResolved: boolean;
  };
  approval: {
    status: ApprovalState;
    note: string;
    approvedBy: string;
    approvedAt: string;
  };
  announcement: string;
  activity: ActivityEntry[];
}

export type ShiftscapeUiAction =
  | { type: "set-view"; view: WorkspaceView }
  | { type: "set-approval-note"; note: string }
  | { type: "run-rehearsal" }
  | { type: "resolve-forklift-conflict" }
  | { type: "trigger-dock-closure" }
  | { type: "attempt-approval" }
  | { type: "reconcile-plan" }
  | { type: "reset" };

const initialActivity: ActivityEntry[] = [
  {
    id: "snapshot-imported",
    time: "21:41",
    actor: "Site systems",
    actorKind: "system",
    description: "Snapshot S18 captured for the Cedar Point night shift.",
  },
  {
    id: "plan-assembled",
    time: "21:43",
    actor: "Atlas · planning agent",
    actorKind: "agent",
    description: "Plan R04 assembled from supervisor constraints and Snapshot S18.",
  },
];

export function createInitialViewModel(): ShiftscapeViewModel {
  return {
    view: "rehearsal",
    shift: {
      facility: "Cedar Point Distribution",
      label: "Night shift",
      date: "Tue 26 Aug",
      window: "22:00–06:00",
      lead: "Jordan Lee",
    },
    conditions: {
      currentSnapshot: "S18",
      dock3: "open",
    },
    plan: {
      revision: "R04",
      basedOnSnapshot: "S18",
      rehearsal: "not-run",
      forkliftConflictResolved: false,
    },
    approval: {
      status: "awaiting",
      note: "",
      approvedBy: "",
      approvedAt: "",
    },
    announcement: "",
    activity: initialActivity.map((entry) => ({ ...entry })),
  };
}

function appendActivity(model: ShiftscapeViewModel, entry: ActivityEntry): ActivityEntry[] {
  if (model.activity.some((item) => item.id === entry.id)) {
    return model.activity;
  }

  return [...model.activity, entry];
}

export function isPlanStale(model: ShiftscapeViewModel): boolean {
  return model.plan.basedOnSnapshot !== model.conditions.currentSnapshot;
}

export function canAttemptApproval(model: ShiftscapeViewModel): boolean {
  return (
    model.plan.rehearsal === "ready" &&
    model.conditions.dock3 === "closed" &&
    model.approval.status !== "approved"
  );
}

export function workspaceStatus(
  model: ShiftscapeViewModel,
): "Conflict" | "Rehearsal required" | "Ready" | "Stale" | "Approved" {
  if (model.approval.status === "approved") {
    return "Approved";
  }

  if (isPlanStale(model)) {
    return "Stale";
  }

  if (!model.plan.forkliftConflictResolved) {
    return "Conflict";
  }

  if (model.plan.rehearsal === "ready") {
    return "Ready";
  }

  return "Rehearsal required";
}

export function timelineFor(model: ShiftscapeViewModel): TimelineEntry[] {
  const forkliftTask: TimelineEntry = model.plan.forkliftConflictResolved
    ? {
        id: "outbound-stage",
        time: "22:30",
        title: "Stage outbound priority pallets",
        detail: "Forklift 07 · lanes B1–B4",
        owner: "Mara Ortiz",
        state: "resolved",
      }
    : {
        id: "outbound-stage",
        time: "22:30",
        title: "Stage outbound priority pallets",
        detail: "Forklift 12 · lanes B1–B4",
        owner: "Mara Ortiz",
        state: "conflict",
      };

  const dockTask: TimelineEntry =
    model.plan.revision === "R05"
      ? {
          id: "priority-unload",
          time: "00:40",
          title: "Unload priority produce at Dock 2",
          detail: "Door 2B · Forklift 07 · cold-chain handoff",
          owner: "Eli Brooks",
          state: "redline",
          previousTitle: "Unload priority produce at Dock 3",
          previousDetail: "Door 3A · Forklift 07 · cold-chain handoff",
        }
      : {
          id: "priority-unload",
          time: "00:40",
          title: "Unload priority produce at Dock 3",
          detail: "Door 3A · Forklift 07 · cold-chain handoff",
          owner: "Eli Brooks",
          state: "standard",
        };

  const carrierTask: TimelineEntry =
    model.plan.revision === "R05"
      ? {
          id: "carrier-check-in",
          time: "00:55",
          title: "Hold carrier at the west apron",
          detail: "Release to Dock 2 after produce clears",
          owner: "Jordan Lee",
          state: "redline",
          previousTitle: "Queue carrier behind Dock 3",
          previousDetail: "Release after priority produce clears",
        }
      : {
          id: "carrier-check-in",
          time: "00:55",
          title: "Queue carrier behind Dock 3",
          detail: "Release after priority produce clears",
          owner: "Jordan Lee",
          state: "standard",
        };

  return [
    {
      id: "handoff",
      time: "22:00",
      title: "Inbound handoff and safety huddle",
      detail: "North muster point · 18-person crew",
      owner: "Jordan Lee",
      state: "standard",
    },
    {
      id: "freezer-replenishment",
      time: "22:20",
      title: "Replenish freezer pick faces",
      detail: "Forklift 12 · aisles F2–F6",
      owner: "Samir Khan",
      state: "standard",
    },
    forkliftTask,
    dockTask,
    carrierTask,
    {
      id: "cycle-count",
      time: "03:20",
      title: "Cycle count high-variance bays",
      detail: "Aisles D8–D12 · two-person verification",
      owner: "Nia Cole",
      state: "standard",
    },
    {
      id: "morning-handoff",
      time: "05:40",
      title: "Prepare morning handoff",
      detail: "Exceptions, equipment state, and dock notes",
      owner: "Jordan Lee",
      state: "standard",
    },
  ];
}

export function shiftscapeUiReducer(
  model: ShiftscapeViewModel,
  action: ShiftscapeUiAction,
): ShiftscapeViewModel {
  switch (action.type) {
    case "set-view":
      return { ...model, view: action.view };

    case "set-approval-note":
      return {
        ...model,
        approval: { ...model.approval, note: action.note },
      };

    case "run-rehearsal": {
      if (model.plan.rehearsal === "ready") {
        return model;
      }

      if (!model.plan.forkliftConflictResolved) {
        return {
          ...model,
          plan: { ...model.plan, rehearsal: "conflict" },
          announcement: "Rehearsal found one resource conflict.",
          activity: appendActivity(model, {
            id: "r04-conflict-found",
            time: "21:46",
            actor: "Atlas · rehearsal agent",
            actorKind: "agent",
            description: "Rehearsal stopped: Forklift 12 is allocated to two tasks at 22:30.",
          }),
        };
      }

      const isReconciledPlan = model.plan.revision === "R05";

      return {
        ...model,
        plan: { ...model.plan, rehearsal: "ready" },
        announcement: `Plan ${model.plan.revision} rehearsal completed. Status Ready.`,
        activity: appendActivity(model, {
          id: isReconciledPlan ? "r05-ready" : "r04-ready",
          time: isReconciledPlan ? "00:41" : "21:50",
          actor: "Atlas · rehearsal agent",
          actorKind: "agent",
          description: `Plan ${model.plan.revision} completed rehearsal with no blocking conflicts.`,
        }),
      };
    }

    case "resolve-forklift-conflict":
      if (model.plan.forkliftConflictResolved) {
        return model;
      }

      return {
        ...model,
        plan: {
          ...model.plan,
          rehearsal: "not-run",
          forkliftConflictResolved: true,
        },
        announcement: "Forklift conflict resolved. Rehearsal is required again.",
        activity: appendActivity(model, {
          id: "forklift-conflict-resolved",
          time: "21:48",
          actor: "Jordan Lee",
          actorKind: "human",
          description: "Reassigned outbound staging from Forklift 12 to Forklift 07.",
        }),
      };

    case "trigger-dock-closure":
      if (model.conditions.dock3 === "closed") {
        return model;
      }

      return {
        ...model,
        conditions: {
          currentSnapshot: "S19",
          dock3: "closed",
        },
        announcement: "Operating conditions changed. Plan R04 is now stale.",
        activity: appendActivity(model, {
          id: "dock-3-closed",
          time: "00:35",
          actor: "Cedar Point site signal",
          actorKind: "signal",
          description: "Dock 3 closed after a restraint inspection; Snapshot S19 superseded S18.",
        }),
      };

    case "attempt-approval": {
      if (!canAttemptApproval(model)) {
        return model;
      }

      if (isPlanStale(model)) {
        return {
          ...model,
          approval: { ...model.approval, status: "rejected-stale" },
          announcement: "Approval rejected. No approval was recorded.",
          activity: appendActivity(model, {
            id: "stale-approval-rejected",
            time: "00:37",
            actor: "Approval control",
            actorKind: "system",
            description:
              "Rejected approval for Plan R04 because Snapshot S19 no longer matched S18.",
          }),
        };
      }

      return {
        ...model,
        approval: {
          ...model.approval,
          status: "approved",
          approvedBy: "Jordan Lee",
          approvedAt: "00:43",
        },
        announcement: `Plan ${model.plan.revision} approved by Jordan Lee.`,
        activity: appendActivity(model, {
          id: "r05-human-approved",
          time: "00:43",
          actor: "Jordan Lee",
          actorKind: "human",
          description: "Approved Plan R05 for operations against Snapshot S19.",
        }),
      };
    }

    case "reconcile-plan":
      if (!isPlanStale(model)) {
        return model;
      }

      return {
        ...model,
        plan: {
          ...model.plan,
          revision: "R05",
          basedOnSnapshot: "S19",
          rehearsal: "not-run",
        },
        approval: { ...model.approval, status: "awaiting" },
        announcement: "Plan R05 reconciled to Snapshot S19. A new rehearsal is required.",
        activity: appendActivity(model, {
          id: "r05-reconciled",
          time: "00:39",
          actor: "Jordan Lee + Atlas",
          actorKind: "agent",
          description:
            "Created Plan R05: rerouted Dock 3 work to Dock 2 and moved carrier staging.",
        }),
      };

    case "reset":
      return createInitialViewModel();

    default: {
      const exhaustiveAction: never = action;
      return exhaustiveAction;
    }
  }
}
