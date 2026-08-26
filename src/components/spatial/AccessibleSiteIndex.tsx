import type {
  SiteObjectKind,
  SiteObjectSelection,
  SpatialSiteModel,
} from "./spatial-workspace.types";

interface SiteIndexItem extends SiteObjectSelection {
  detail: string;
}

interface AccessibleSiteIndexProps {
  model: SpatialSiteModel;
  selectedObjectId?: string | undefined;
  onSelectObject?: ((selection: SiteObjectSelection) => void) | undefined;
  onFocusObject: (id: string) => void;
}

function item(id: string, kind: SiteObjectKind, label: string, detail: string): SiteIndexItem {
  return { id, kind, label, detail };
}

function collectItems(model: SpatialSiteModel): SiteIndexItem[] {
  return [
    item(
      "east-wing-structure",
      "structure",
      "East wing structure",
      "Level 02 concrete-pour workface",
    ),
    item(
      model.crane.id,
      "crane",
      model.crane.label,
      `${model.crane.exclusionRadius.toFixed(1)} metre exclusion radius`,
    ),
    ...model.gates.map((gate) =>
      item(gate.id, "gate", gate.label, `${gate.status}${gate.locked ? ", locked" : ""}`),
    ),
    ...model.zones.map((zone) =>
      item(zone.id, "staging-zone", zone.label, `${zone.kind.replaceAll("-", " ")} zone`),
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
        barrier.locked ? "locked position" : "movable barrier",
      ),
    ),
    ...model.conflicts.map((conflict) =>
      item(
        conflict.id,
        "conflict",
        conflict.label,
        `${conflict.severity}, minute ${conflict.startMinute} to ${conflict.endMinute}${conflict.resolvedInProposal ? ", resolved in proposal" : ""}`,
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
  selectedObjectId,
  onSelectObject,
  onFocusObject,
}: AccessibleSiteIndexProps) {
  const items = collectItems(model);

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
              className={selectedObjectId === siteItem.id ? "is-selected" : undefined}
              aria-pressed={selectedObjectId === siteItem.id}
              onClick={() => {
                onSelectObject?.(siteItem);
                onFocusObject(siteItem.id);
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
