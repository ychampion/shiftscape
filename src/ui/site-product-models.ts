import type { MetricComparisonItem, ProductTone, ShiftBriefingModel } from "../components/product";
import type { SimulationMetrics } from "../spatial/contracts";

import {
  formatDistance,
  formatDuration,
  formatRehearsalTime,
  type SiteWorkspaceContext,
} from "./site-runtime";

const BASELINE_PROMPT =
  "Read the exact live Riverside Medical Center east-wing pour state. Inspect the opening baseline rehearsal, focus its highest-risk spatial conflict, then create a non-destructive ghost proposal that preserves emergency access and public sidewalk access. Do not change the physical world or approve anything.";

const RECOVERY_PROMPT =
  "The Riverside site changed. Re-read the exact live world and explain why the prior proposal is stale. Revise the proposal around every locked human constraint, run the candidate rehearsal, focus any remaining conflict, and request human review only if the calculated result is ready. Do not weaken constraints or approve anything.";

const REHEARSAL_PROMPT =
  "Run the deterministic rehearsal for the current Riverside ghost proposal. Compare it with the opening baseline, focus the highest-risk remaining event if one exists, and request human review only when the exact current result passes. Do not approve anything.";

const REVIEW_PROMPT =
  "Request human review of the exact current Riverside proposal and its current candidate rehearsal. Do not approve the plan or change the physical site.";

const BRIEFING_PROMPT =
  "Read the current human-approved Riverside shift briefing in structured form. Do not change the site, plan, approval, or audit history.";

export function exactSitePrompt(context: SiteWorkspaceContext): string {
  if (context.currentApproval) return BRIEFING_PROMPT;
  if (context.activeProposal && !context.proposalFresh) return RECOVERY_PROMPT;
  if (context.currentReviewRequest) return REVIEW_PROMPT;
  if (context.activeProposal) return REHEARSAL_PROMPT;
  return BASELINE_PROMPT;
}

export function workspaceStatus(context: SiteWorkspaceContext): {
  readonly label: string;
  readonly tone: ProductTone;
} {
  if (context.currentApproval) return { label: "Approved planning aid", tone: "positive" };
  if (context.activeProposal && !context.proposalFresh) {
    return { label: "Proposal stale", tone: "critical" };
  }
  if (context.currentReviewRequest) return { label: "Awaiting human review", tone: "info" };
  if (context.candidateRehearsal) {
    const metrics = context.candidateRehearsal.report.metrics;
    return passesReview(metrics)
      ? { label: "Rehearsal ready", tone: "positive" }
      : { label: "Conflicts remain", tone: "warning" };
  }
  if (context.activeProposal) return { label: "Proposal needs rehearsal", tone: "info" };
  return { label: "Baseline risks found", tone: "warning" };
}

export function passesReview(metrics: SimulationMetrics): boolean {
  return (
    metrics.blockingConflictCount === 0 &&
    metrics.criticalConflictCount === 0 &&
    metrics.blockageDurationSeconds === 0 &&
    metrics.emergencyAccessBlockageSeconds === 0 &&
    metrics.publicSidewalkBlockageSeconds === 0 &&
    metrics.workerVehicleProximityEvents === 0 &&
    metrics.craneZoneViolations === 0 &&
    metrics.vehicleOverlapEvents === 0 &&
    (metrics.minimumVehicleClearanceMm === null || metrics.minimumVehicleClearanceMm >= 0) &&
    metrics.concreteVolumeRequirementMet
  );
}

function trend(
  baseline: number,
  proposal: number | undefined,
  lowerIsBetter = true,
): MetricComparisonItem["trend"] {
  if (proposal === undefined) return "informational";
  if (proposal === baseline) return "unchanged";
  const improved = lowerIsBetter ? proposal < baseline : proposal > baseline;
  return improved ? "improved" : "worsened";
}

function signedDelta(
  baseline: number,
  proposal: number | undefined,
  format: (value: number) => string = (value) => String(Math.abs(value)),
): string {
  if (proposal === undefined) return "Awaiting candidate rehearsal";
  const delta = proposal - baseline;
  if (delta === 0) return "No change";
  return `${delta > 0 ? "+" : "−"}${format(delta)}`;
}

function optionalValue(value: number | undefined, format: (value: number) => string): string {
  return value === undefined ? "—" : format(value);
}

export function rehearsalMetricItems(
  baseline: SimulationMetrics,
  proposal?: SimulationMetrics,
): readonly MetricComparisonItem[] {
  const proposalClearance = proposal?.minimumWorkerVehicleClearanceMm ?? undefined;
  const proposalHasNoProximityExposure =
    proposal !== undefined && proposal.minimumWorkerVehicleClearanceMm === null;
  const baselineClearance = baseline.minimumWorkerVehicleClearanceMm ?? 0;
  return [
    {
      id: "conflicts",
      label: "Blocking / all conflicts",
      baseline: {
        value: `${baseline.blockingConflictCount} / ${baseline.conflictCount}`,
        accessibleLabel: `${baseline.blockingConflictCount} blocking of ${baseline.conflictCount} total baseline conflicts`,
      },
      proposal: {
        value: proposal ? `${proposal.blockingConflictCount} / ${proposal.conflictCount}` : "—",
        ...(proposal
          ? {
              accessibleLabel: `${proposal.blockingConflictCount} blocking of ${proposal.conflictCount} total proposal conflicts`,
            }
          : {}),
      },
      deltaLabel: signedDelta(baseline.blockingConflictCount, proposal?.blockingConflictCount),
      trend: trend(baseline.blockingConflictCount, proposal?.blockingConflictCount),
    },
    {
      id: "blockage",
      label: "Protected blockage",
      baseline: { value: formatDuration(baseline.blockageDurationSeconds) },
      proposal: {
        value: optionalValue(proposal?.blockageDurationSeconds, formatDuration),
      },
      deltaLabel: signedDelta(
        baseline.blockageDurationSeconds,
        proposal?.blockageDurationSeconds,
        (value) => formatDuration(Math.abs(value)),
      ),
      trend: trend(baseline.blockageDurationSeconds, proposal?.blockageDurationSeconds),
    },
    {
      id: "reversing",
      label: "Reversing",
      baseline: { value: String(baseline.reversingCount) },
      proposal: { value: optionalValue(proposal?.reversingCount, String) },
      deltaLabel: signedDelta(baseline.reversingCount, proposal?.reversingCount),
      trend: trend(baseline.reversingCount, proposal?.reversingCount),
    },
    {
      id: "queue",
      label: "Gate + pump queue",
      baseline: {
        value: formatDuration(baseline.totalQueueSeconds),
        accessibleLabel: `${formatDuration(baseline.totalGateQueueSeconds)} gate queue plus ${formatDuration(baseline.totalServiceQueueSeconds)} pump queue; maximum pump queue length ${baseline.maximumServiceQueueLength}`,
      },
      proposal: {
        value: optionalValue(proposal?.totalQueueSeconds, formatDuration),
        ...(proposal
          ? {
              accessibleLabel: `${formatDuration(proposal.totalGateQueueSeconds)} gate queue plus ${formatDuration(proposal.totalServiceQueueSeconds)} pump queue; maximum pump queue length ${proposal.maximumServiceQueueLength}`,
            }
          : {}),
      },
      deltaLabel: signedDelta(baseline.totalQueueSeconds, proposal?.totalQueueSeconds, (value) =>
        formatDuration(Math.abs(value)),
      ),
      trend: trend(baseline.totalQueueSeconds, proposal?.totalQueueSeconds),
    },
    {
      id: "worker-clearance",
      label: "Minimum clearance",
      baseline: { value: formatDistance(baseline.minimumWorkerVehicleClearanceMm) },
      proposal: {
        value:
          proposal === undefined
            ? "—"
            : proposalHasNoProximityExposure
              ? "Clear"
              : formatDistance(proposalClearance ?? null),
      },
      deltaLabel: proposalHasNoProximityExposure
        ? "No proximity exposure"
        : signedDelta(baselineClearance, proposalClearance, (value) =>
            formatDistance(Math.abs(value)),
          ),
      trend: proposalHasNoProximityExposure
        ? baseline.minimumWorkerVehicleClearanceMm === null
          ? "unchanged"
          : "improved"
        : trend(baselineClearance, proposalClearance, false),
    },
    {
      id: "worker-proximity",
      label: "Worker proximity",
      baseline: { value: String(baseline.workerVehicleProximityEvents) },
      proposal: { value: optionalValue(proposal?.workerVehicleProximityEvents, String) },
      deltaLabel: signedDelta(
        baseline.workerVehicleProximityEvents,
        proposal?.workerVehicleProximityEvents,
      ),
      trend: trend(baseline.workerVehicleProximityEvents, proposal?.workerVehicleProximityEvents),
    },
    {
      id: "vehicle-overlap",
      label: "Vehicle overlaps",
      baseline: {
        value: String(baseline.vehicleOverlapEvents),
        accessibleLabel: `${baseline.vehicleOverlapEvents} physical vehicle overlap events; minimum clearance ${formatDistance(baseline.minimumVehicleClearanceMm)}`,
      },
      proposal: {
        value: optionalValue(proposal?.vehicleOverlapEvents, String),
        ...(proposal
          ? {
              accessibleLabel: `${proposal.vehicleOverlapEvents} physical vehicle overlap events; minimum clearance ${formatDistance(proposal.minimumVehicleClearanceMm)}`,
            }
          : {}),
      },
      deltaLabel: signedDelta(baseline.vehicleOverlapEvents, proposal?.vehicleOverlapEvents),
      trend: trend(baseline.vehicleOverlapEvents, proposal?.vehicleOverlapEvents),
    },
    {
      id: "crane",
      label: "Crane-zone events",
      baseline: { value: String(baseline.craneZoneViolations) },
      proposal: { value: optionalValue(proposal?.craneZoneViolations, String) },
      deltaLabel: signedDelta(baseline.craneZoneViolations, proposal?.craneZoneViolations),
      trend: trend(baseline.craneZoneViolations, proposal?.craneZoneViolations),
    },
    {
      id: "turnaround",
      label: "Avg turnaround",
      baseline: { value: formatDuration(baseline.averageTruckTurnaroundSeconds) },
      proposal: {
        value: optionalValue(proposal?.averageTruckTurnaroundSeconds, formatDuration),
      },
      deltaLabel: signedDelta(
        baseline.averageTruckTurnaroundSeconds,
        proposal?.averageTruckTurnaroundSeconds,
        (value) => formatDuration(Math.abs(value)),
      ),
      trend: trend(baseline.averageTruckTurnaroundSeconds, proposal?.averageTruckTurnaroundSeconds),
    },
    {
      id: "pour-complete",
      label: "Last unload complete",
      baseline: {
        value:
          baseline.lastUnloadCompleteSecond === null
            ? "Incomplete"
            : formatRehearsalTime(baseline.lastUnloadCompleteSecond),
      },
      proposal: {
        value:
          proposal === undefined
            ? "—"
            : proposal.lastUnloadCompleteSecond === null
              ? "Incomplete"
              : formatRehearsalTime(proposal.lastUnloadCompleteSecond),
      },
      deltaLabel:
        baseline.lastUnloadCompleteSecond === null || proposal?.lastUnloadCompleteSecond == null
          ? proposal === undefined
            ? "Awaiting candidate rehearsal"
            : "Pour sequence incomplete"
          : signedDelta(
              baseline.lastUnloadCompleteSecond,
              proposal.lastUnloadCompleteSecond,
              (value) => formatDuration(Math.abs(value)),
            ),
      trend:
        baseline.lastUnloadCompleteSecond === null
          ? "informational"
          : trend(
              baseline.lastUnloadCompleteSecond,
              proposal?.lastUnloadCompleteSecond ?? undefined,
            ),
    },
    {
      id: "volume",
      label: "Concrete delivered",
      baseline: {
        value: String(baseline.deliveredConcreteVolumeCubicYards),
        unit: "yd³",
      },
      proposal: {
        value: optionalValue(proposal?.deliveredConcreteVolumeCubicYards, String),
        unit: "yd³",
      },
      deltaLabel:
        proposal === undefined
          ? "Awaiting candidate rehearsal"
          : proposal.concreteVolumeRequirementMet
            ? `${proposal.deliveredConcreteVolumeCubicYards}/${proposal.requiredConcreteVolumeCubicYards} yd³ requirement met`
            : `${proposal.remainingConcreteVolumeCubicYards} yd³ short`,
      trend:
        proposal === undefined
          ? "informational"
          : proposal.concreteVolumeRequirementMet
            ? "improved"
            : "worsened",
    },
  ];
}

function lockedConstraintLabels(context: SiteWorkspaceContext): string[] {
  const world = context.world.snapshot;
  return world.lockedConstraints.map((constraint) => {
    if (constraint.kind === "gate_state") {
      const gate = world.gates.find((item) => item.id === constraint.gateId);
      return `${gate?.name ?? constraint.gateId} must remain ${constraint.requiredState}.`;
    }
    if (constraint.kind === "zone_access") {
      const zone = world.zones.find((item) => item.id === constraint.zoneId);
      return `${zone?.name ?? constraint.zoneId} must remain ${constraint.requiredAccess} for this pour.`;
    }
    if (constraint.kind === "barrier_position") {
      const barrier = world.barriers.find((item) => item.id === constraint.barrierId);
      return `${barrier?.name ?? constraint.barrierId} remains at its locked surveyed position.`;
    }
    return constraint.reason;
  });
}

export function shiftBriefingModel(context: SiteWorkspaceContext): ShiftBriefingModel {
  const briefing = context.latestBriefing;
  const world = context.world.snapshot;
  const plan = context.plan.snapshot;
  const arrivalSequence = plan.movements.map((movement) => {
    const truck = world.trucks.find((item) => item.id === movement.truckId);
    const route = world.routes.find((item) => item.id === movement.routeId);
    return `${formatRehearsalTime(movement.scheduledArrivalSecond)} · ${truck?.label ?? movement.truckId} · ${route?.name ?? movement.routeId}`;
  });
  const siteControls = lockedConstraintLabels(context);
  const fallbackControls = briefing?.lines.slice(0, 3) ?? [
    "No human-locked site constraints have been recorded for this revision.",
  ];
  const clearance = world.settings.workerVehicleClearanceMm / 1_000;
  const approval = context.currentApproval;

  return {
    title: briefing?.planTitle ?? plan.title,
    shiftWindowLabel: `Tomorrow · ${formatDuration(world.settings.horizonSeconds)} deterministic movement window`,
    objective: `${plan.movements.length} mixers · ${world.pourRequirement.requiredVolumeCubicYards} yd³ east-wing slab pour`,
    arrivalSequence,
    siteControls: siteControls.length > 0 ? siteControls : fallbackControls,
    stopWorkTriggers: [
      `Stop and re-rehearse if field conditions no longer match W${context.worldRevision}.`,
      "Stop mixer movement if hospital emergency access or the public sidewalk is obstructed.",
      `Stop if worker–vehicle clearance falls below ${clearance.toFixed(1)} m.`,
    ],
    approvalLabel: approval
      ? `Approved by ${approval.approvedBy.name}`
      : "Human approval has not been recorded",
    revisionLabel: `W${context.worldRevision} · P${context.planRevision}${briefing ? ` · ${briefing.fingerprint.slice(0, 12)}` : ""}`,
  };
}
