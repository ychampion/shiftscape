import type {
  AppliedWorldEvent,
  BarrierPositionConstraint,
  GateStateConstraint,
  GroundConditionConstraint,
  LockedConstraint,
  NoTruckAreaConstraint,
  SiteWorld,
  SpatialNote,
  WorldChange,
  WorldEvent,
  ZoneAccessConstraint,
} from "./contracts.js";
import { assertPointMm, assertPolygon, assertPolyline } from "./geometry.js";

function assertChangeReferences(world: SiteWorld, change: WorldChange): void {
  if (world.lockedConstraints.some((constraint) => constraint.id === change.constraintId)) {
    throw new Error(`Locked constraint ${change.constraintId} already exists.`);
  }
  switch (change.kind) {
    case "set_gate_state":
      if (!world.gates.some((gate) => gate.id === change.gateId)) {
        throw new Error(`Unknown gate ${change.gateId}.`);
      }
      if (
        world.lockedConstraints.some(
          (constraint) => constraint.kind === "gate_state" && constraint.gateId === change.gateId,
        )
      ) {
        throw new Error(`Gate ${change.gateId} already has an active locked constraint.`);
      }
      break;
    case "lock_zone_access":
      if (!world.zones.some((zone) => zone.id === change.zoneId)) {
        throw new Error(`Unknown zone ${change.zoneId}.`);
      }
      if (
        world.lockedConstraints.some(
          (constraint) => constraint.kind === "zone_access" && constraint.zoneId === change.zoneId,
        )
      ) {
        throw new Error(`Zone ${change.zoneId} already has an active locked constraint.`);
      }
      break;
    case "move_barrier": {
      const barrier = world.barriers.find((candidate) => candidate.id === change.barrierId);
      if (barrier === undefined) throw new Error(`Unknown barrier ${change.barrierId}.`);
      if (!barrier.movable) throw new Error(`Barrier ${change.barrierId} is not movable.`);
      if (
        world.lockedConstraints.some(
          (constraint) =>
            constraint.kind === "barrier_position" && constraint.barrierId === change.barrierId,
        )
      ) {
        throw new Error(`Barrier ${change.barrierId} already has an active locked constraint.`);
      }
      assertPolyline(change.path);
      break;
    }
    case "add_no_truck_note":
      if (world.notes.some((note) => note.id === change.noteId)) {
        throw new Error(`Spatial note ${change.noteId} already exists.`);
      }
      assertPointMm(change.position, `${change.noteId}.position`);
      assertPolygon(change.area);
      break;
    case "set_ground_condition":
      if (
        !world.movementGraph.groundRegions.some((region) => region.id === change.groundRegionId)
      ) {
        throw new Error(`Unknown ground region ${change.groundRegionId}.`);
      }
      if (
        world.lockedConstraints.some(
          (constraint) =>
            constraint.kind === "ground_condition" &&
            constraint.groundRegionId === change.groundRegionId,
        )
      ) {
        throw new Error(
          `Ground region ${change.groundRegionId} already has an active locked constraint.`,
        );
      }
      break;
  }
}

function lockedTargetKey(change: WorldChange): string | undefined {
  switch (change.kind) {
    case "set_gate_state":
      return `gate:${change.gateId}`;
    case "lock_zone_access":
      return `zone:${change.zoneId}`;
    case "move_barrier":
      return `barrier:${change.barrierId}`;
    case "add_no_truck_note":
      return undefined;
    case "set_ground_condition":
      return `ground:${change.groundRegionId}`;
  }
}

function constraintForChange(eventId: string, change: WorldChange): LockedConstraint {
  switch (change.kind) {
    case "set_gate_state": {
      const constraint: GateStateConstraint = {
        id: change.constraintId,
        kind: "gate_state",
        sourceEventId: eventId,
        gateId: change.gateId,
        requiredState: change.state,
        locked: true,
      };
      return constraint;
    }
    case "lock_zone_access": {
      const constraint: ZoneAccessConstraint = {
        id: change.constraintId,
        kind: "zone_access",
        sourceEventId: eventId,
        zoneId: change.zoneId,
        requiredAccess: change.access,
        prohibitedFor: change.prohibitedFor,
        locked: true,
      };
      return constraint;
    }
    case "move_barrier": {
      const constraint: BarrierPositionConstraint = {
        id: change.constraintId,
        kind: "barrier_position",
        sourceEventId: eventId,
        barrierId: change.barrierId,
        requiredPath: change.path,
        locked: true,
      };
      return constraint;
    }
    case "add_no_truck_note": {
      const constraint: NoTruckAreaConstraint = {
        id: change.constraintId,
        kind: "no_truck_area",
        sourceEventId: eventId,
        area: change.area,
        reason: change.text,
        locked: true,
      };
      return constraint;
    }
    case "set_ground_condition": {
      const constraint: GroundConditionConstraint = {
        id: change.constraintId,
        kind: "ground_condition",
        sourceEventId: eventId,
        groundRegionId: change.groundRegionId,
        requiredCondition: change.condition,
        requiredVehicleAccess: change.vehicleAccess,
        locked: true,
      };
      return constraint;
    }
  }
}

export function applyWorldEvent(
  world: SiteWorld,
  event: WorldEvent,
): { readonly world: SiteWorld; readonly receipt: AppliedWorldEvent } {
  if (event.expectedWorldRevision !== world.revision) {
    throw new Error(
      `World event ${event.id} expected revision ${event.expectedWorldRevision}, received ${world.revision}.`,
    );
  }
  if (event.changes.length === 0) throw new Error(`World event ${event.id} has no changes.`);
  if (new Set(event.changes.map((change) => change.constraintId)).size !== event.changes.length) {
    throw new Error(`World event ${event.id} contains duplicate constraint identities.`);
  }
  const lockedTargets = event.changes.flatMap((change) => {
    const target = lockedTargetKey(change);
    return target === undefined ? [] : [target];
  });
  if (new Set(lockedTargets).size !== lockedTargets.length) {
    throw new Error(`World event ${event.id} contains multiple locks for the same site target.`);
  }
  event.changes.forEach((change) => assertChangeReferences(world, change));

  let gates = world.gates;
  let zones = world.zones;
  let barriers = world.barriers;
  let notes = world.notes;
  let movementGraph = world.movementGraph;
  const constraints = [...world.lockedConstraints];

  for (const change of event.changes) {
    constraints.push(constraintForChange(event.id, change));
    switch (change.kind) {
      case "set_gate_state":
        gates = gates.map((gate) =>
          gate.id === change.gateId ? { ...gate, state: change.state } : gate,
        );
        break;
      case "lock_zone_access":
        zones = zones.map((zone) =>
          zone.id === change.zoneId ? { ...zone, access: change.access } : zone,
        );
        break;
      case "move_barrier":
        barriers = barriers.map((barrier) =>
          barrier.id === change.barrierId ? { ...barrier, path: change.path } : barrier,
        );
        break;
      case "add_no_truck_note": {
        const note: SpatialNote = {
          id: change.noteId,
          text: change.text,
          position: change.position,
          severity: "stop",
          sourceEventId: event.id,
        };
        notes = [...notes, note];
        break;
      }
      case "set_ground_condition":
        movementGraph = {
          ...movementGraph,
          groundRegions: movementGraph.groundRegions.map((region) =>
            region.id === change.groundRegionId
              ? {
                  ...region,
                  condition: change.condition,
                  vehicleAccess: change.vehicleAccess,
                }
              : region,
          ),
        };
        break;
    }
  }

  const nextWorld: SiteWorld = {
    ...world,
    revision: world.revision + 1,
    gates,
    zones,
    barriers,
    movementGraph,
    lockedConstraints: constraints,
    notes,
  };
  return {
    world: nextWorld,
    receipt: {
      event,
      beforeRevision: world.revision,
      afterRevision: nextWorld.revision,
      beforeWorld: world,
    },
  };
}

/**
 * Restores every pre-event site value while keeping the revision monotonic so
 * proposals created against either side of the undo cannot be replayed.
 */
export function undoWorldEvent(world: SiteWorld, receipt: AppliedWorldEvent): SiteWorld {
  if (world.revision !== receipt.afterRevision) {
    throw new Error(
      `Undo for ${receipt.event.id} requires revision ${receipt.afterRevision}, received ${world.revision}.`,
    );
  }
  return {
    ...receipt.beforeWorld,
    revision: world.revision + 1,
  };
}
