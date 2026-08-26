import { useEffect, useMemo, useRef, useState } from "react";

import "../../styles/site-workspace.css";

import { AccessibleSiteIndex } from "./AccessibleSiteIndex";
import { SiteScene } from "./SiteScene";
import { SiteToolbar, type SiteFocusPreset } from "./SiteToolbar";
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
  return (
    model.gates.find((item) => item.id === objectId)?.position ??
    model.zones.find((item) => item.id === objectId)?.center ??
    model.barriers.find((item) => item.id === objectId)?.position ??
    model.vehicles.find((item) => item.id === objectId)?.position ??
    model.crews.find((item) => item.id === objectId)?.position ??
    model.conflicts.find((item) => item.id === objectId)?.position ??
    model.constraints.find((item) => item.id === objectId)?.position ??
    model.notes.find((item) => item.id === objectId)?.position ??
    model.uncertainties.find((item) => item.id === objectId)?.position ??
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
  selectedObjectId,
  focusRequest,
  isPlaying,
  className,
  notePlacementEnabled,
  onTimelineChange,
  onPlaybackToggle,
  onViewModeChange,
  onSelectObject,
  onPlaceNote,
}: SpatialWorkspaceProps) {
  const reducedMotion = useReducedMotion();
  const focusSequence = useRef(0);
  const [localFocus, setLocalFocus] = useState<SiteFocusRequest | undefined>();
  const activeFocus = focusRequest ?? localFocus;

  const activeConflict = useMemo(
    () =>
      scene.conflicts.find(
        (conflict) =>
          timeline.currentMinute >= conflict.startMinute &&
          timeline.currentMinute <= conflict.endMinute,
      ) ?? scene.conflicts.find((conflict) => !conflict.resolvedInProposal),
    [scene.conflicts, timeline.currentMinute],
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
    setLocalFocus(next);
  };

  const focusPreset = (preset: SiteFocusPreset) => {
    if (preset === "overview") {
      setFocus("site", [0, 0], [27, 33, 35], 47);
      return;
    }
    if (preset === "active-conflict" && activeConflict) {
      setFocus(activeConflict.id, activeConflict.position, undefined, 69);
      onSelectObject?.({ id: activeConflict.id, kind: "conflict", label: activeConflict.label });
      return;
    }
    if (preset === "gate-b") {
      const gateId = findGateB(scene);
      if (gateId) setFocus(gateId, focusPointForObject(scene, gateId), undefined, 68);
      return;
    }
    if (preset === "pour-zone") {
      const pourZone = scene.zones.find((zone) => zone.kind === "pour");
      if (pourZone) setFocus(pourZone.id, pourZone.center, undefined, 66);
      return;
    }
    setFocus("public-sidewalk", [0, 10.5], [16, 21, 29], 58);
  };

  const focusObject = (objectId: string) => {
    const point = focusPointForObject(scene, objectId);
    setFocus(objectId, point, undefined, 67);
  };

  const rootClassName = ["site-workspace", className].filter(Boolean).join(" ");
  const currentConflictCount = scene.conflicts.filter(
    (conflict) =>
      timeline.currentMinute >= conflict.startMinute &&
      timeline.currentMinute <= conflict.endMinute,
  ).length;

  return (
    <section className={rootClassName} aria-labelledby="spatial-workspace-title">
      <header className="site-workspace__header">
        <div>
          <p className="site-workspace__eyebrow">
            Shared live site · world revision {scene.worldRevision}
          </p>
          <h2 id="spatial-workspace-title">{scene.siteName}</h2>
          <p>{scene.operationLabel}</p>
        </div>
        <div className="site-workspace__live-state" aria-label={`Site state: ${scene.statusLabel}`}>
          <span aria-hidden="true" />
          <div>
            <strong>{scene.statusLabel}</strong>
            <small>{legendLabel(viewMode)}</small>
          </div>
        </div>
      </header>

      <div className="site-workspace__stage">
        <div className="site-workspace__canvas-frame">
          <div className="site-workspace__scene-meta" aria-hidden="true">
            <span>Riverside Medical Center</span>
            <strong>
              {currentConflictCount > 0
                ? `${currentConflictCount} active conflict${currentConflictCount === 1 ? "" : "s"}`
                : "No active conflicts"}
            </strong>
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
            <span>
              <i className="is-live" />
              Live movement
            </span>
            <span>
              <i className="is-baseline" />
              Baseline ghost
            </span>
            <span>
              <i className="is-proposal" />
              Proposal ghost
            </span>
            <span>
              <i className="is-constraint" />
              Locked reality
            </span>
            <span>
              <i className="is-conflict" />
              Conflict heat
            </span>
          </div>
          <p className="visually-hidden">
            Isometric construction site for {scene.siteName}. It contains {scene.gates.length}{" "}
            gates, {scene.vehicles.length}
            vehicles, {scene.crews.length} crews, and {scene.conflicts.length} calculated conflicts.
            Use the site object index after the canvas for an equivalent structured view.
          </p>
        </div>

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
      </div>

      <AccessibleSiteIndex
        model={scene}
        onFocusObject={focusObject}
        {...(selectedObjectId ? { selectedObjectId } : {})}
        {...(onSelectObject
          ? { onSelectObject: (selection: SiteObjectSelection) => onSelectObject(selection) }
          : {})}
      />
    </section>
  );
}
