import type { MetricComparisonItem, ProductTone, ShiftBriefingModel } from "../components/product";
import type { SimulationMetrics } from "../spatial/contracts";
import { resolvePlanRoutes } from "../spatial/index.js";

import {
  formatDistance,
  formatDuration,
  formatRehearsalTime,
  type SiteWorkspaceContext,
} from "./site-runtime";

export interface RehearsalEpisodeCounts {
  readonly total: number;
  readonly critical: number;
  readonly rawEvents: number;
}

const BASELINE_PROMPT =
  "Read the exact live Riverside Medical Center east-wing pour state and the page context I am looking at. Inspect the opening hazard rehearsal, then inspect the server-owned movement graph from the entry gates and service point. Compose a continuous route from edge IDs rather than selecting a complete route answer, schedule the pour, and run the non-destructive ghost rehearsal. Preserve emergency access and public sidewalk access. If safe planning depends on missing site truth at the selected object or ground region, ask the superintendent a field question instead of guessing. Do not change physical reality or approve anything.";

const RECOVERY_PROMPT =
  "The Riverside site changed. Re-read the exact live world and page context, explain why the prior proposal is stale, and inspect the movement graph again. Compose a fresh edge-ID route around every locked human field constraint, run the candidate rehearsal and the operational-v1 robustness rehearsal, focus any remaining hazard episode, and request human review only if the exact current evidence is ready. Do not weaken constraints or approve anything.";

const REHEARSAL_PROMPT =
  "Run the deterministic rehearsal for the current Riverside edge-composed ghost proposal. Compare it with the opening baseline, focus the highest-risk remaining hazard episode if one exists, then run the bounded operational-v1 robustness rehearsal. Request human review only when the exact current result and realistic delay/closure conditions are ready. Do not approve anything.";

const REVIEW_PROMPT =
  "Request human review of the exact current Riverside proposal and its current candidate rehearsal. Do not approve the plan or change the physical site.";

const BRIEFING_PROMPT =
  "Read the current human-approved Riverside shift briefing in structured form. Do not change the site, plan, approval, or audit history.";

const FIELD_QUESTION_PENDING_PROMPT =
  "A superintendent field question is pending in the live Riverside site. Focus its exact location and wait for the human answer. Do not infer, answer, commit, or route around unverified field truth. After the world revision advances, re-read the site and movement graph before composing a fresh plan.";

export function exactSitePrompt(context: SiteWorkspaceContext): string {
  if (context.currentApproval) return BRIEFING_PROMPT;
  if (context.pendingFieldQuestion) return FIELD_QUESTION_PENDING_PROMPT;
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
    if (!passesReview(metrics)) return { label: "Hazards remain", tone: "warning" };
    if (context.currentRobustness === undefined) {
      return { label: "Needs robustness rehearsal", tone: "info" };
    }
    return context.currentRobustness.report.robust
      ? { label: "Operationally rehearsed", tone: "positive" }
      : { label: "Variation failed", tone: "critical" };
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
  episodeCounts?: {
    readonly baseline: RehearsalEpisodeCounts;
    readonly proposal?: RehearsalEpisodeCounts;
  },
): readonly MetricComparisonItem[] {
  const baselineEpisodeCount = episodeCounts?.baseline.total ?? baseline.conflictCount;
  const proposalEpisodeCount = proposal
    ? (episodeCounts?.proposal?.total ?? proposal.conflictCount)
    : undefined;
  const baselineCriticalEpisodeCount =
    episodeCounts?.baseline.critical ?? baseline.criticalConflictCount;
  const proposalCriticalEpisodeCount = proposal
    ? (episodeCounts?.proposal?.critical ?? proposal.criticalConflictCount)
    : undefined;
  const baselineRawEventCount = episodeCounts?.baseline.rawEvents ?? baseline.conflictCount;
  const proposalRawEventCount = proposal
    ? (episodeCounts?.proposal?.rawEvents ?? proposal.conflictCount)
    : undefined;
  const proposalClearance = proposal?.minimumWorkerVehicleClearanceMm ?? undefined;
  const proposalHasNoProximityExposure =
    proposal !== undefined && proposal.minimumWorkerVehicleClearanceMm === null;
  const baselineClearance = baseline.minimumWorkerVehicleClearanceMm ?? 0;
  return [
    {
      id: "conflicts",
      label: "Critical / hazard episodes",
      baseline: {
        value: `${baselineCriticalEpisodeCount} / ${baselineEpisodeCount}`,
        accessibleLabel: `${baselineCriticalEpisodeCount} critical of ${baselineEpisodeCount} baseline hazard episodes, derived from ${baselineRawEventCount} raw evidence intervals`,
      },
      proposal: {
        value: proposal ? `${proposalCriticalEpisodeCount} / ${proposalEpisodeCount}` : "—",
        ...(proposal
          ? {
              accessibleLabel: `${proposalCriticalEpisodeCount} critical of ${proposalEpisodeCount} proposal hazard episodes, derived from ${proposalRawEventCount} raw evidence intervals`,
            }
          : {}),
      },
      deltaLabel: signedDelta(baselineCriticalEpisodeCount, proposalCriticalEpisodeCount),
      trend: trend(baselineCriticalEpisodeCount, proposalCriticalEpisodeCount),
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
    if (constraint.kind === "ground_condition") {
      const region = world.movementGraph.groundRegions.find(
        (item) => item.id === constraint.groundRegionId,
      );
      return `${region?.name ?? constraint.groundRegionId} is locked as ${constraint.requiredCondition}; truck access ${constraint.requiredVehicleAccess}.`;
    }
    return constraint.reason;
  });
}

export function shiftBriefingModel(context: SiteWorkspaceContext): ShiftBriefingModel {
  const briefing = context.latestBriefing;
  const world = context.world.snapshot;
  const plan = context.plan.snapshot;
  const routes = new Map(resolvePlanRoutes(world, plan).map((route) => [route.id, route]));
  const arrivalSequence = plan.movements.map((movement) => {
    const truck = world.trucks.find((item) => item.id === movement.truckId);
    const route = routes.get(movement.routeId);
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
