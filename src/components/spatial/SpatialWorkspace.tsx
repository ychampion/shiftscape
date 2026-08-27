import { useEffect, useMemo, useRef, useState } from "react";

import "../../styles/site-workspace.css";

import { AccessibleSiteIndex } from "./AccessibleSiteIndex";
import { SiteScene } from "./SiteScene";
import { SiteToolbar, type SiteFocusPreset } from "./SiteToolbar";
import { conflictIsVisible, minuteLabel } from "./site-geometry";
import type {
  SiteCoordinate,
  SiteFocusRequest,
  SiteObjectSelection,
  SpatialWorkspaceProps,
} from "./spatial-workspace.types";

function useReducedMotion(): boolean {
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window === "undefined"
      ? false
      : window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return reducedMotion;
}

function findGateB(model: SpatialWorkspaceProps["scene"]): string | undefined {
  return model.gates.find((gate) => gate.label.toLocaleLowerCase().includes("gate b"))?.id;
}

function focusPointForObject(
  model: SpatialWorkspaceProps["scene"],
  objectId: string,
): SiteCoordinate | undefined {
  if (objectId === "site" || objectId === model.boundary.id) return model.boundary.center;
  return (
    model.gates.find((item) => item.id === objectId)?.position ??
    model.groundRegions.find((item) => item.id === objectId)?.center ??
    model.zones.find((item) => item.id === objectId)?.center ??
    model.barriers.find((item) => item.id === objectId)?.position ??
    model.vehicles.find((item) => item.id === objectId)?.position ??
    model.crews.find((item) => item.id === objectId)?.position ??
    model.conflicts.find((item) => item.id === objectId)?.position ??
    model.constraints.find((item) => item.id === objectId)?.position ??
    model.notes.find((item) => item.id === objectId)?.position ??
    model.uncertainties.find((item) => item.id === objectId)?.position ??
    model.routes.find((item) => item.id === objectId)?.points[0] ??
    (model.crane.id === objectId ? model.crane.position : undefined)
  );
}

function legendLabel(mode: SpatialWorkspaceProps["viewMode"]): string {
  if (mode === "baseline") return "Baseline movement ghost";
  if (mode === "proposal") return "Proposed movement ghost";
  if (mode === "compare") return "Baseline and proposal overlaid";
  return "Current approved movement";
}

export function SpatialWorkspace({
  scene,
  timeline,
  viewMode,
  candidateRehearsalPresent = false,
  selectedObjectId,
  focusRequest,
  isPlaying,
  className,
  embedded = false,
  notePlacementEnabled,
  onTimelineChange,
  onPlaybackToggle,
  onViewModeChange,
  onSelectObject,
  onPlaceNote,
}: SpatialWorkspaceProps) {
  const reducedMotion = useReducedMotion();
  const focusSequence = useRef(0);
  const [localFocus, setLocalFocus] = useState<{
    readonly request: SiteFocusRequest;
    readonly externalFocusId: string | undefined;
  }>();
  const activeFocus =
    localFocus?.externalFocusId === focusRequest?.id ? localFocus?.request : focusRequest;

  const activeConflict = useMemo(
    () =>
      scene.conflicts.find(
        (conflict) =>
          conflictIsVisible(conflict, viewMode) &&
          timeline.currentMinute >= conflict.startMinute &&
          timeline.currentMinute <= conflict.endMinute,
      ) ??
      scene.conflicts.find(
        (conflict) => conflictIsVisible(conflict, viewMode) && !conflict.resolvedInProposal,
      ),
    [scene.conflicts, timeline.currentMinute, viewMode],
  );

  const setFocus = (
    targetId: string,
    lookAt?: SiteCoordinate,
    cameraPosition?: readonly [number, number, number],
    zoom?: number,
  ) => {
    focusSequence.current += 1;
    const next: SiteFocusRequest = {
      id: `workspace-focus-${focusSequence.current}`,
      targetId,
      ...(lookAt ? { lookAt } : {}),
      ...(cameraPosition ? { cameraPosition } : {}),
      ...(zoom ? { zoom } : {}),
    };
    setLocalFocus({ request: next, externalFocusId: focusRequest?.id });
  };

  const focusPreset = (preset: SiteFocusPreset) => {
    if (preset === "overview") {
      setFocus("site", scene.boundary.center);
      return;
    }
    if (preset === "active-conflict" && activeConflict) {
      setFocus(activeConflict.id, activeConflict.position, undefined, 28);
      onSelectObject?.({ id: activeConflict.id, kind: "conflict", label: activeConflict.label });
      return;
    }
    if (preset === "gate-b") {
      const gateId = findGateB(scene);
      if (gateId) setFocus(gateId, focusPointForObject(scene, gateId), undefined, 26);
      return;
    }
    if (preset === "pour-zone") {
      const pourZone = scene.zones.find((zone) => zone.kind === "pour");
      if (pourZone) setFocus(pourZone.id, pourZone.center, undefined, 27);
      return;
    }
    const publicSidewalk = scene.zones.find((zone) => zone.kind === "public-sidewalk");
    if (publicSidewalk) setFocus(publicSidewalk.id, publicSidewalk.center, undefined, 22);
  };

  const focusObject = (objectId: string) => {
    const point = focusPointForObject(scene, objectId);
    setFocus(objectId, point, undefined, 26);
  };

  const rootClassName = [
    "site-workspace",
    embedded ? "site-workspace--embedded" : undefined,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const proposalConflicts = scene.conflicts.filter((conflict) => conflict.layer === "proposal");
  const compareHasCandidateRehearsal = candidateRehearsalPresent;
  const riskConflicts =
    viewMode === "compare" && compareHasCandidateRehearsal
      ? proposalConflicts
      : scene.conflicts.filter((conflict) => conflictIsVisible(conflict, viewMode));
  const currentConflictCount = riskConflicts.filter(
    (conflict) =>
      timeline.currentMinute >= conflict.startMinute &&
      timeline.currentMinute <= conflict.endMinute,
  ).length;
  const futureConflicts = riskConflicts.filter(
    (conflict) => conflict.startMinute > timeline.currentMinute,
  );
  const firstFutureConflict = futureConflicts.reduce<(typeof futureConflicts)[number] | undefined>(
    (earliest, conflict) =>
      earliest === undefined || conflict.startMinute < earliest.startMinute ? conflict : earliest,
    undefined,
  );
  const riskLabel =
    currentConflictCount > 0
      ? `${currentConflictCount} active now`
      : firstFutureConflict
        ? `0 active now · ${futureConflicts.length} ahead · first ${minuteLabel(firstFutureConflict.startMinute)}`
        : viewMode === "compare" || viewMode === "proposal"
          ? candidateRehearsalPresent
            ? "No remaining risk in the candidate plan"
            : "Candidate not rehearsed"
          : "No remaining risk in this layer";

  return (
    <section className={rootClassName} aria-labelledby="spatial-workspace-title">
      <div className="site-workspace__stage">
        <div className="site-workspace__canvas-frame">
          <header className="site-workspace__header">
            <div className="site-workspace__identity">
              <p className="site-workspace__eyebrow">
                World W{scene.worldRevision} · issued P{scene.planRevision ?? "—"}
              </p>
              <h2 id="spatial-workspace-title">{scene.siteName}</h2>
              <p className="site-workspace__operation-label">{scene.operationLabel}</p>
            </div>
            <div
              className="site-workspace__live-state"
              aria-label={`Site state: ${scene.statusLabel}`}
            >
              <span aria-hidden="true" />
              <div>
                <strong>{scene.statusLabel}</strong>
                <small className="visually-hidden">{legendLabel(viewMode)}</small>
              </div>
            </div>
          </header>
          <div className="site-workspace__scene-meta" aria-hidden="true">
            <strong>{riskLabel}</strong>
          </div>
          {notePlacementEnabled ? (
            <div className="site-workspace__placement-cue" role="status">
              Place note · select a point in the site
            </div>
          ) : null}
          <SiteScene
            model={scene}
            timeline={timeline}
            viewMode={viewMode}
            reducedMotion={reducedMotion}
            {...(selectedObjectId ? { selectedObjectId } : {})}
            {...(activeFocus ? { focusRequest: activeFocus } : {})}
            {...(onSelectObject ? { onSelectObject } : {})}
            {...(notePlacementEnabled ? { notePlacementEnabled: true } : {})}
            {...(onPlaceNote ? { onPlaceNote } : {})}
          />
          <div className="site-workspace__legend" aria-label="Spatial layer legend">
            <span aria-label="Live movement">
              <i className="is-live" />
              Live movement
            </span>
            <span aria-label="Baseline movement ghost">
              <i className="is-baseline" />
              Baseline ghost
            </span>
            <span aria-label="Proposed movement ghost">
              <i className="is-proposal" />
              Proposal ghost
            </span>
            <span aria-label="Locked physical constraints">
              <i className="is-constraint" />
              Locked reality
            </span>
            <span aria-label="Calculated hazard heat">
              <i className="is-conflict" />
              Hazard heat
            </span>
          </div>
          {embedded ? (
            <SiteToolbar
              compact
              model={scene}
              timeline={timeline}
              viewMode={viewMode}
              onFocusPreset={focusPreset}
              {...(onViewModeChange ? { onViewModeChange } : {})}
            />
          ) : null}
          <p className="visually-hidden">
            Isometric construction site for {scene.siteName}. It contains {scene.gates.length}{" "}
            gates, {scene.vehicles.length}
            vehicles, {scene.crews.length} crews, and{" "}
            {scene.conflicts.filter((conflict) => conflictIsVisible(conflict, viewMode)).length}{" "}
            calculated hazard episodes in this spatial layer. Use the site object index after the
            canvas for an equivalent structured view.
          </p>
        </div>

        {embedded ? null : (
          <SiteToolbar
            model={scene}
            timeline={timeline}
            viewMode={viewMode}
            onFocusPreset={focusPreset}
            {...(typeof isPlaying === "boolean" ? { isPlaying } : {})}
            {...(onTimelineChange ? { onTimelineChange } : {})}
            {...(onPlaybackToggle ? { onPlaybackToggle } : {})}
            {...(onViewModeChange ? { onViewModeChange } : {})}
          />
        )}
      </div>

      <AccessibleSiteIndex
        model={scene}
        viewMode={viewMode}
        onFocusObject={focusObject}
        {...(selectedObjectId ? { selectedObjectId } : {})}
        {...(onSelectObject
          ? { onSelectObject: (selection: SiteObjectSelection) => onSelectObject(selection) }
          : {})}
      />
    </section>
  );
}
