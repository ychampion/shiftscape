import type {
  SiteObjectKind,
  SiteObjectSelection,
  SpatialSiteModel,
  SiteViewMode,
} from "./spatial-workspace.types";
import { conflictIsVisible } from "./site-geometry";

interface SiteIndexItem extends SiteObjectSelection {
  detail: string;
}

interface AccessibleSiteIndexProps {
  model: SpatialSiteModel;
  viewMode: SiteViewMode;
  selectedObjectId?: string | undefined;
  onSelectObject?: ((selection: SiteObjectSelection) => void) | undefined;
  onFocusObject: (id: string) => void;
}

function item(id: string, kind: SiteObjectKind, label: string, detail: string): SiteIndexItem {
  return { id, kind, label, detail };
}

function collectItems(model: SpatialSiteModel, viewMode: SiteViewMode): SiteIndexItem[] {
  const visibleRoutes = model.routes.filter(
    (route) =>
      route.kind !== "truck" ||
      route.layer === viewMode ||
      (viewMode === "compare" && (route.layer === "baseline" || route.layer === "proposal")),
  );
  const routesById = new Map<string, (typeof visibleRoutes)[number]>();
  visibleRoutes.forEach((route) => routesById.set(route.id, route));
  return [
    item(
      model.crane.id,
      "crane",
      model.crane.label,
      `${model.crane.exclusionRadiusMetres.toFixed(1)} metre exclusion radius`,
    ),
    ...model.gates.map((gate) =>
      item(gate.id, "gate", gate.label, `${gate.status}${gate.locked ? ", locked" : ""}`),
    ),
    ...model.zones.map((zone) =>
      item(zone.id, "staging-zone", zone.label, `${zone.kind.replaceAll("-", " ")} zone`),
    ),
    ...model.groundRegions.map((region) =>
      item(
        region.id,
        "ground-region",
        region.label,
        `${region.condition} ground, truck access ${region.vehicleAccess}${region.locked ? ", locked by the superintendent" : ""}`,
      ),
    ),
    ...[...routesById.values()].map((route) =>
      item(
        route.id,
        "route",
        route.label,
        `${route.kind} path${route.reversingSegments?.length ? `, ${route.reversingSegments.length} reversing segments` : ""}`,
      ),
    ),
    ...model.vehicles.map((vehicle) =>
      item(
        vehicle.id,
        "truck",
        vehicle.label,
        `${vehicle.kind.replaceAll("-", " ")}${vehicle.state ? `, ${vehicle.state}` : ""}`,
      ),
    ),
    ...model.crews.map((crew) =>
      item(crew.id, "crew", crew.label, `${crew.headcount ?? 0} people`),
    ),
    ...model.barriers.map((barrier) =>
      item(
        barrier.id,
        "barrier",
        barrier.label,
        `${barrier.locked ? "locked position" : "movable barrier"}, ${barrier.clearanceMetres.toFixed(1)} metre clearance`,
      ),
    ),
    ...model.conflicts
      .filter((conflict) => conflictIsVisible(conflict, viewMode))
      .map((conflict) =>
        item(
          conflict.id,
          "conflict",
          conflict.label,
          `${conflict.severity} ${conflict.hazardKind.replaceAll("_", " ")} episode, minute ${conflict.startMinute} to ${conflict.endMinute}, ${conflict.eventCount} raw evidence interval${conflict.eventCount === 1 ? "" : "s"}, ${conflict.exposureSeconds} seconds exposure${conflict.resolvedInProposal ? ", resolved in proposal" : ""}`,
        ),
      ),
    ...model.constraints.map((constraint) =>
      item(
        constraint.id,
        "constraint",
        constraint.label,
        `locked ${constraint.kind.replaceAll("-", " ")}`,
      ),
    ),
    ...model.notes.map((note) =>
      item(note.id, "note", note.label, `spatial note${note.locked ? ", locked" : ""}`),
    ),
    ...model.uncertainties.map((uncertainty) =>
      item(
        uncertainty.id,
        "uncertainty",
        uncertainty.label,
        `${Math.round(uncertainty.confidence * 100)}% confidence`,
      ),
    ),
  ];
}

export function AccessibleSiteIndex({
  model,
  viewMode,
  selectedObjectId,
  onSelectObject,
  onFocusObject,
}: AccessibleSiteIndexProps) {
  const items = collectItems(model, viewMode);

  return (
    <details className="site-object-index">
      <summary>
        <span>Site object index</span>
        <small>{items.length} spatial objects and conditions</small>
      </summary>
      <p>
        This structured list is the accessible equivalent of the spatial view. Select an item to
        focus the same shared scene state.
      </p>
      <ul>
        {items.map((siteItem) => (
          <li key={`${siteItem.kind}-${siteItem.id}`}>
            <button
              type="button"
              data-site-kind={siteItem.kind}
              className={selectedObjectId === siteItem.id ? "is-selected" : undefined}
              aria-pressed={selectedObjectId === siteItem.id}
              onClick={(event) => {
                onSelectObject?.({
                  id: siteItem.id,
                  kind: siteItem.kind,
                  label: siteItem.label,
                });
                onFocusObject(siteItem.id);
                const details = event.currentTarget.closest("details");
                details?.removeAttribute("open");
                details?.querySelector<HTMLElement>("summary")?.focus();
              }}
            >
              <span>
                <strong>{siteItem.label}</strong>
                <small>{siteItem.kind.replaceAll("-", " ")}</small>
              </span>
              <span>{siteItem.detail}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
