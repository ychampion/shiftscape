/* eslint-disable react-hooks/immutability -- R3F camera choreography is intentionally imperative inside the render loop. */
import { Html, Line, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import {
  actorPositionAtMinute,
  clusterVisibleConflicts,
  fitOrthographicZoom,
  type SiteConflictCluster,
} from "./site-geometry";
import type {
  SiteCoordinate,
  SiteFocusRequest,
  SiteObjectKind,
  SiteObjectSelection,
  SiteRoute,
  SiteTimeline,
  SiteViewMode,
  SpatialSiteModel,
} from "./spatial-workspace.types";

function browserSupportsWebGl(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }),
    );
  } catch {
    return false;
  }
}

interface SiteSceneProps {
  model: SpatialSiteModel;
  timeline: SiteTimeline;
  viewMode: SiteViewMode;
  selectedObjectId?: string | undefined;
  focusRequest?: SiteFocusRequest | undefined;
  notePlacementEnabled?: boolean | undefined;
  reducedMotion: boolean;
  onSelectObject?: ((selection: SiteObjectSelection) => void) | undefined;
  onPlaceNote?: ((position: SiteCoordinate) => void) | undefined;
}

type SceneLayerProps = Omit<SiteSceneProps, "focusRequest">;

const COLORS = {
  barrier: "#d65f2d",
  baseline: "#e59738",
  concreteLight: "#d9d5c8",
  conflict: "#d94b34",
  constraint: "#743b86",
  crew: "#344fc2",
  emergency: "#50775f",
  groundClosed: "#b85a3a",
  groundOpen: "#8e9a76",
  live: "#1b6a5b",
  proposal: "#31a9c0",
  sidewalk: "#dad4c6",
  soil: "#a8926f",
  staging: "#b6a672",
  washout: "#668392",
} as const;

const SITE_CANVAS_CAMERA = { position: [29, 34, 37] as const, zoom: 12, near: 0.1, far: 180 };
const SITE_CANVAS_DPR: [number, number] = [1, 1.75];
const SITE_CANVAS_GL = {
  antialias: true,
  alpha: false,
  powerPreference: "high-performance" as const,
};

function toVector3(point: SiteCoordinate, y = 0): [number, number, number] {
  return [point[0], y, point[1]];
}

function selectObject(
  event: ThreeEvent<MouseEvent>,
  onSelectObject: SceneLayerProps["onSelectObject"],
  id: string,
  kind: SiteObjectKind,
  label: string,
): void {
  event.stopPropagation();
  onSelectObject?.({ id, kind, label });
}

function objectPosition(
  model: SpatialSiteModel,
  id: string | undefined,
): SiteCoordinate | undefined {
  if (!id) return undefined;
  if (id === "site" || id === model.boundary.id) return model.boundary.center;

  const positioned = [
    ...model.gates.map((item) => ({ id: item.id, point: item.position })),
    ...model.zones.map((item) => ({ id: item.id, point: item.center })),
    ...model.groundRegions.map((item) => ({ id: item.id, point: item.center })),
    ...model.barriers.map((item) => ({ id: item.id, point: item.position })),
    ...model.crews.map((item) => ({ id: item.id, point: item.position })),
    ...model.conflicts.map((item) => ({ id: item.id, point: item.position })),
    ...model.constraints.map((item) => ({ id: item.id, point: item.position })),
    ...model.notes.map((item) => ({ id: item.id, point: item.position })),
    ...model.uncertainties.map((item) => ({ id: item.id, point: item.position })),
    ...model.vehicles.flatMap((item) =>
      item.position ? [{ id: item.id, point: item.position }] : [],
    ),
    { id: model.crane.id, point: model.crane.position },
  ];
  const match = positioned.find((item) => item.id === id);
  if (match) return match.point;

  const route = model.routes.find((item) => item.id === id);
  return route?.points[0];
}

function operationOverviewPoints(model: SpatialSiteModel): readonly SiteCoordinate[] {
  const zonePoints = model.zones
    .filter((zone) =>
      ["pour", "staging", "emergency-access", "existing-structure"].includes(zone.kind),
    )
    .flatMap((zone) => zone.polygon);
  const points = [
    ...zonePoints,
    ...model.barriers.flatMap((barrier) => barrier.path),
    model.crane.position,
  ];
  return points.length >= 3 ? points : model.boundary.points;
}

function pointCloudCenter(points: readonly SiteCoordinate[]): SiteCoordinate {
  const xs = points.map((point) => point[0]);
  const zs = points.map((point) => point[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
}

function CameraDirector({
  model,
  request,
  reducedMotion,
}: {
  model: SpatialSiteModel;
  request?: SiteFocusRequest | undefined;
  reducedMotion: boolean;
}) {
  const { camera, invalidate, size } = useThree();
  const operationPoints = useMemo(() => operationOverviewPoints(model), [model]);
  const operationCenter = useMemo(() => pointCloudCenter(operationPoints), [operationPoints]);
  const appliedSignature = useRef<string | undefined>(undefined);
  const motion = useRef<{
    active: boolean;
    elapsed: number;
    fromPosition: THREE.Vector3;
    toPosition: THREE.Vector3;
    fromZoom: number;
    toZoom: number;
    target: THREE.Vector3;
  } | null>(null);

  useEffect(() => {
    if (!(camera instanceof THREE.OrthographicCamera)) return;

    const signature = request
      ? `request:${request.id}`
      : `operation:${operationPoints.map((point) => point.join(",")).join(";")}:${size.width}:${size.height}`;
    if (appliedSignature.current === signature) return;
    appliedSignature.current = signature;

    const focus =
      request?.lookAt ??
      objectPosition(model, request?.targetId) ??
      (!request ? operationCenter : model.boundary.center);
    const target = new THREE.Vector3(focus[0], 0.5, focus[1]);
    const overview = request?.targetId === "site" || request?.targetId === model.boundary.id;
    const operationOverview = !request;
    const fallbackPosition: readonly [number, number, number] = overview
      ? [focus[0] + 29, 34, focus[1] + 37]
      : operationOverview
        ? [focus[0] + 22, 29, focus[1] + 27]
        : [focus[0] + 15, 24, focus[1] + 18];
    const requestedPosition = request?.cameraPosition ?? fallbackPosition;
    const toPosition = new THREE.Vector3(...requestedPosition);
    const fittedZoom = fitOrthographicZoom(
      operationOverview ? operationPoints : model.boundary.points,
      size,
      requestedPosition,
      focus,
    );
    const toZoom = overview
      ? fittedZoom
      : operationOverview
        ? fittedZoom * 1.08
        : Math.min(request?.zoom ?? fittedZoom * 2.15, fittedZoom * 3.2);

    if (reducedMotion) {
      camera.position.copy(toPosition);
      camera.zoom = toZoom;
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      motion.current = null;
      invalidate();
      return;
    }

    motion.current = {
      active: true,
      elapsed: 0,
      fromPosition: camera.position.clone(),
      toPosition,
      fromZoom: camera.zoom,
      toZoom,
      target,
    };
  }, [camera, invalidate, model, operationCenter, operationPoints, reducedMotion, request, size]);

  useFrame((_, delta) => {
    const current = motion.current;
    if (!current?.active || !(camera instanceof THREE.OrthographicCamera)) return;

    current.elapsed += delta;
    const linearProgress = Math.min(1, current.elapsed / 0.85);
    const eased = 1 - Math.pow(1 - linearProgress, 3);
    camera.position.lerpVectors(current.fromPosition, current.toPosition, eased);
    camera.zoom = THREE.MathUtils.lerp(current.fromZoom, current.toZoom, eased);
    camera.lookAt(current.target);
    camera.updateProjectionMatrix();

    if (linearProgress >= 1) current.active = false;
  });

  return null;
}

function polygonShape(points: readonly SiteCoordinate[]): THREE.Shape {
  const shape = new THREE.Shape();
  const first = points[0];
  if (!first) return shape;
  shape.moveTo(first[0], -first[1]);
  points.slice(1).forEach(([x, z]) => shape.lineTo(x, -z));
  shape.closePath();
  return shape;
}

function SiteBoundaryLayer({ model, onSelectObject }: SceneLayerProps) {
  const shape = useMemo(() => polygonShape(model.boundary.points), [model.boundary.points]);
  const outline = useMemo(
    () => [
      ...model.boundary.points.map((point) => toVector3(point, 0.035)),
      toVector3(model.boundary.points[0] ?? model.boundary.center, 0.035),
    ],
    [model.boundary.center, model.boundary.points],
  );

  return (
    <group
      onClick={(event) =>
        selectObject(event, onSelectObject, model.boundary.id, "structure", model.boundary.label)
      }
    >
      <mesh receiveShadow position={[0, -0.24, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <extrudeGeometry
          args={[shape, { depth: 0.26, bevelEnabled: false, curveSegments: 1, steps: 1 }]}
        />
        <meshStandardMaterial color={COLORS.soil} roughness={0.96} />
      </mesh>
      <Line points={outline} color="#4a554e" lineWidth={2.2} />
    </group>
  );
}

function groundRegionColor(
  condition: SpatialSiteModel["groundRegions"][number]["condition"],
  vehicleAccess: SpatialSiteModel["groundRegions"][number]["vehicleAccess"],
): string {
  if (vehicleAccess === "closed" || ["soft", "waterlogged", "unstable"].includes(condition)) {
    return COLORS.groundClosed;
  }
  if (condition === "paved") return "#89918d";
  if (condition === "gravel") return "#9b907c";
  return COLORS.groundOpen;
}

function GroundRegionLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.groundRegions.map((region) => {
        const selected = selectedObjectId === region.id;
        const color = groundRegionColor(region.condition, region.vehicleAccess);
        const restricted = region.vehicleAccess === "closed";
        const outline = [
          ...region.polygon.map((point) => toVector3(point, 0.055)),
          toVector3(region.polygon[0] ?? region.center, 0.055),
        ];
        return (
          <group
            key={region.id}
            onClick={(event) =>
              selectObject(event, onSelectObject, region.id, "ground-region", region.label)
            }
          >
            <PolygonSurface
              points={region.polygon}
              color={color}
              y={0.04}
              opacity={selected ? 0.42 : restricted ? 0.3 : 0.12}
              selected={selected}
            />
            <Line
              points={outline}
              color={selected ? "#fff4a5" : color}
              lineWidth={selected ? 3 : restricted ? 2 : 0.8}
              dashed={!selected}
              dashSize={restricted ? 0.42 : 0.7}
              gapSize={restricted ? 0.22 : 0.46}
            />
            {selected || restricted || region.locked ? (
              <Html center position={toVector3(region.center, 0.72)} zIndexRange={[3, 1]}>
                <div
                  className={`site-scene-label site-scene-label--persistent${selected ? " is-selected" : ""}${region.locked ? " site-scene-label--locked" : ""}`}
                  title={region.label}
                >
                  {region.label} · {region.condition} · trucks {region.vehicleAccess}
                  {region.locked ? " · locked" : ""}
                </div>
              </Html>
            ) : null}
          </group>
        );
      })}
    </group>
  );
}

function PolygonSurface({
  points,
  color,
  y,
  opacity = 1,
  selected = false,
}: {
  points: readonly SiteCoordinate[];
  color: string;
  y: number;
  opacity?: number;
  selected?: boolean;
}) {
  const shape = useMemo(() => polygonShape(points), [points]);
  return (
    <mesh receiveShadow position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <shapeGeometry args={[shape]} />
      <meshStandardMaterial
        color={color}
        emissive={selected ? color : "#000000"}
        emissiveIntensity={selected ? 0.35 : 0}
        transparent={opacity < 1}
        opacity={opacity}
        depthWrite={opacity >= 1}
        roughness={0.9}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

function PourWorkface({
  zone,
  selected,
}: {
  zone: SpatialSiteModel["zones"][number];
  selected: boolean;
}) {
  const shape = useMemo(() => polygonShape(zone.polygon), [zone.polygon]);
  const rebar = useMemo(() => {
    const [width, depth] = zone.size;
    return [
      ...Array.from({ length: 5 }, (_, index) => {
        const x = zone.center[0] - width / 2 + (width * (index + 1)) / 6;
        return [
          [x, 0.51, zone.center[1] - depth / 2],
          [x, 0.51, zone.center[1] + depth / 2],
        ] as const;
      }),
      ...Array.from({ length: 5 }, (_, index) => {
        const z = zone.center[1] - depth / 2 + (depth * (index + 1)) / 6;
        return [
          [zone.center[0] - width / 2, 0.51, z],
          [zone.center[0] + width / 2, 0.51, z],
        ] as const;
      }),
    ];
  }, [zone.center, zone.size]);
  const outline = useMemo(
    () => [
      ...zone.polygon.map((point) => toVector3(point, 0.5)),
      toVector3(zone.polygon[0] ?? zone.center, 0.5),
    ],
    [zone.center, zone.polygon],
  );
  return (
    <group>
      <mesh castShadow receiveShadow position={[0, 0.12, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <extrudeGeometry
          args={[shape, { depth: 0.36, bevelEnabled: false, curveSegments: 1, steps: 1 }]}
        />
        <meshStandardMaterial
          color={selected ? "#d8c677" : COLORS.concreteLight}
          emissive={selected ? "#6a5515" : "#000000"}
          emissiveIntensity={selected ? 0.28 : 0}
          roughness={0.82}
        />
      </mesh>
      {rebar.map((points, index) => (
        <Line
          key={index}
          points={points}
          color="#596963"
          lineWidth={0.8}
          transparent
          opacity={0.58}
        />
      ))}
      <Line points={outline} color="#777b74" lineWidth={1.5} />
    </group>
  );
}

function ExistingStructure({
  zone,
  selected,
}: {
  zone: SpatialSiteModel["zones"][number];
  selected: boolean;
}) {
  const height = zone.height ?? 8;
  const shape = useMemo(() => polygonShape(zone.polygon), [zone.polygon]);
  const roofOutline = useMemo(
    () => [
      ...zone.polygon.map((point) => toVector3(point, height + 0.12)),
      toVector3(zone.polygon[0] ?? zone.center, height + 0.12),
    ],
    [height, zone.center, zone.polygon],
  );
  const [width, depth] = zone.size;

  return (
    <group>
      <mesh castShadow receiveShadow position={[0, 0.08, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <extrudeGeometry
          args={[shape, { depth: height, bevelEnabled: false, curveSegments: 1, steps: 1 }]}
        />
        <meshStandardMaterial
          color={selected ? "#f1d988" : "#d8dedb"}
          emissive={selected ? "#7c6418" : "#000000"}
          emissiveIntensity={selected ? 0.25 : 0}
          roughness={0.74}
        />
      </mesh>
      {[0.24, 0.46, 0.68].map((fraction) => (
        <mesh
          key={fraction}
          position={[zone.center[0], height * fraction, zone.center[1] - depth / 2 - 0.05]}
        >
          <boxGeometry args={[width * 0.78, 0.28, 0.1]} />
          <meshStandardMaterial color="#5c7d82" emissive="#274c53" emissiveIntensity={0.12} />
        </mesh>
      ))}
      <mesh position={[zone.center[0], height + 0.18, zone.center[1]]}>
        <boxGeometry args={[Math.min(3.2, width * 0.3), 0.22, 0.72]} />
        <meshStandardMaterial color="#c94a37" />
      </mesh>
      <mesh position={[zone.center[0], height + 0.19, zone.center[1]]}>
        <boxGeometry args={[0.72, 0.24, Math.min(3.2, depth * 0.3)]} />
        <meshStandardMaterial color="#c94a37" />
      </mesh>
      <Line points={roofOutline} color="#697772" lineWidth={1.4} />
    </group>
  );
}

function NotePlacementSurface({
  boundary,
  enabled,
  onPlaceNote,
}: {
  boundary: SpatialSiteModel["boundary"];
  enabled: boolean;
  onPlaceNote?: ((position: SiteCoordinate) => void) | undefined;
}) {
  const shape = useMemo(() => polygonShape(boundary.points), [boundary.points]);
  return (
    <mesh
      position={[0, 0.56, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      onClick={(event) => {
        if (!enabled || !onPlaceNote) return;
        event.stopPropagation();
        onPlaceNote([event.point.x, event.point.z]);
      }}
    >
      <shapeGeometry args={[shape]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

function zoneCanvasLabel(kind: SpatialSiteModel["zones"][number]["kind"]): string {
  if (kind === "pour") return "Pour workface";
  if (kind === "staging") return "Truck staging";
  if (kind === "washout") return "Washout";
  if (kind === "emergency-access") return "Emergency access";
  if (kind === "existing-structure") return "Occupied hospital";
  if (kind === "public-sidewalk") return "Public sidewalk";
  if (kind === "welfare") return "Crew welfare";
  if (kind === "restricted") return "Restricted area";
  return "Site boundary";
}

function zoneLabelIsPersistent(kind: SpatialSiteModel["zones"][number]["kind"]): boolean {
  return (
    kind === "pour" ||
    kind === "staging" ||
    kind === "existing-structure" ||
    kind === "emergency-access" ||
    kind === "public-sidewalk"
  );
}

function ZoneLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.zones.map((zone) => {
        const selected = selectedObjectId === zone.id;
        const color =
          zone.kind === "site-boundary"
            ? "#a99b80"
            : zone.kind === "existing-structure"
              ? "#d8dedb"
              : zone.kind === "pour"
                ? COLORS.concreteLight
                : zone.kind === "staging"
                  ? COLORS.staging
                  : zone.kind === "washout"
                    ? COLORS.washout
                    : zone.kind === "emergency-access"
                      ? COLORS.emergency
                      : zone.kind === "public-sidewalk"
                        ? COLORS.sidewalk
                        : zone.kind === "welfare"
                          ? COLORS.concreteLight
                          : COLORS.conflict;
        const outlineHeight =
          zone.kind === "existing-structure"
            ? (zone.height ?? 8) + 0.12
            : zone.kind === "pour"
              ? 0.52
              : 0.16;
        const outline = [
          ...zone.polygon.map((point) => toVector3(point, outlineHeight)),
          toVector3(zone.polygon[0] ?? zone.center, outlineHeight),
        ];
        return (
          <group
            key={zone.id}
            onClick={(event) =>
              selectObject(event, onSelectObject, zone.id, "staging-zone", zone.label)
            }
          >
            {zone.kind === "pour" ? (
              <PourWorkface zone={zone} selected={selected} />
            ) : zone.kind === "existing-structure" ? (
              <ExistingStructure zone={zone} selected={selected} />
            ) : (
              <PolygonSurface
                points={zone.polygon}
                color={color}
                y={zone.kind === "site-boundary" ? 0.025 : 0.075}
                opacity={zone.kind === "site-boundary" ? 0.96 : zone.locked ? 0.86 : 0.72}
                selected={selected}
              />
            )}
            <Line
              points={outline}
              color={selected ? "#fff4a5" : color}
              lineWidth={selected ? 3 : 1.5}
              dashed={
                zone.kind !== "pour" &&
                zone.kind !== "site-boundary" &&
                zone.kind !== "existing-structure"
              }
              dashSize={0.45}
              gapSize={0.28}
            />
            {zone.kind === "site-boundary" ||
            (!selected && !zone.locked && !zoneLabelIsPersistent(zone.kind)) ? null : (
              <Html
                center
                position={toVector3(
                  zone.center,
                  zone.kind === "existing-structure"
                    ? (zone.height ?? 8) + 1
                    : zone.kind === "pour"
                      ? 1.25
                      : 0.6,
                )}
                zIndexRange={[3, 1]}
              >
                <div
                  className={`site-scene-label site-scene-label--persistent${selected ? " is-selected" : ""}${zone.locked ? " site-scene-label--locked" : ""}`}
                  title={zone.label}
                >
                  {zoneCanvasLabel(zone.kind)}
                </div>
              </Html>
            )}
          </group>
        );
      })}
    </group>
  );
}

function GateLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.gates.map((gate) => {
        const selected = selectedObjectId === gate.id;
        const closed = gate.status === "closed";
        const halfWidth = gate.width / 2;
        const gateColor = closed
          ? COLORS.conflict
          : gate.status === "restricted"
            ? COLORS.baseline
            : COLORS.live;
        return (
          <group
            key={gate.id}
            position={toVector3(gate.position, 0)}
            rotation={[0, gate.rotation ?? 0, 0]}
            onClick={(event) => selectObject(event, onSelectObject, gate.id, "gate", gate.label)}
          >
            {[-halfWidth, halfWidth].map((x) => (
              <mesh key={x} castShadow position={[x, 1, 0]}>
                <boxGeometry args={[0.3, 2, 0.3]} />
                <meshStandardMaterial color="#585f5a" roughness={0.7} />
              </mesh>
            ))}
            {closed ? (
              <group>
                <mesh castShadow position={[0, 1.15, 0]}>
                  <boxGeometry args={[gate.width, 0.16, 0.16]} />
                  <meshStandardMaterial
                    color={selected ? "#fff3a6" : gateColor}
                    emissive={selected ? gateColor : "#000000"}
                    emissiveIntensity={selected ? 0.7 : 0}
                  />
                </mesh>
                <mesh castShadow position={[0, 0.35, 0]}>
                  <boxGeometry args={[gate.width, 0.16, 0.16]} />
                  <meshStandardMaterial color={gateColor} />
                </mesh>
              </group>
            ) : (
              <mesh position={[0, 0.12, 0]}>
                <boxGeometry args={[gate.width, 0.12, 0.32]} />
                <meshStandardMaterial
                  color={selected ? "#fff3a6" : gateColor}
                  emissive={selected ? gateColor : "#000000"}
                  emissiveIntensity={selected ? 0.7 : 0}
                />
              </mesh>
            )}
            {selected || closed || gate.locked ? (
              <Html center position={[0, 2.65, 0]} zIndexRange={[3, 1]}>
                <div
                  className={`site-scene-label site-scene-label--persistent site-scene-label--gate site-scene-label--${gate.status}${selected ? " is-selected" : ""}`}
                  title={gate.label}
                >
                  {gate.label.split(" · ")[0]} · {gate.status}
                  {gate.locked ? " · locked" : ""}
                </div>
              </Html>
            ) : null}
          </group>
        );
      })}
    </group>
  );
}

function RouteIntentArrow({
  point,
  heading,
  color,
  reducedMotion,
  delay,
}: {
  point: SiteCoordinate;
  heading: number;
  color: string;
  reducedMotion: boolean;
  delay: number;
}) {
  const ref = useRef<THREE.Mesh>(null);

  useFrame(({ clock }) => {
    if (!ref.current || reducedMotion) return;
    const pulse = 1 + Math.sin(clock.elapsedTime * 3.4 + delay) * 0.16;
    ref.current.scale.setScalar(pulse);
  });

  return (
    <mesh ref={ref} position={toVector3(point, 0.34)} rotation={[Math.PI / 2, 0, -heading]}>
      <coneGeometry args={[0.32, 0.72, 3]} />
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.35} />
    </mesh>
  );
}

function routeColor(route: SiteRoute): string {
  if (route.layer === "baseline") return COLORS.baseline;
  if (route.layer === "proposal") return COLORS.proposal;
  if (route.kind === "crew") return COLORS.crew;
  if (route.kind === "emergency") return COLORS.emergency;
  return COLORS.live;
}

function routeIsVisible(route: SiteRoute, mode: SiteViewMode): boolean {
  if (route.kind !== "truck") return true;
  if (mode === "live") return route.layer === "live";
  if (mode === "baseline") return route.layer === "baseline";
  if (mode === "proposal") return route.layer === "proposal";
  return route.layer === "baseline" || route.layer === "proposal";
}

function constraintCanvasLabel(
  model: SpatialSiteModel,
  constraint: SpatialSiteModel["constraints"][number],
): string {
  const targetLabel =
    model.gates.find((item) => item.id === constraint.targetId)?.label ??
    model.zones.find((item) => item.id === constraint.targetId)?.label ??
    model.groundRegions.find((item) => item.id === constraint.targetId)?.label ??
    model.barriers.find((item) => item.id === constraint.targetId)?.label;
  const conciseTarget = targetLabel?.split(" · ")[0];
  if (constraint.kind === "gate-closed") return `${conciseTarget ?? "Gate"} · locked closed`;
  if (constraint.kind === "sidewalk-open") {
    return `${conciseTarget ?? "Public sidewalk"} · locked open`;
  }
  if (constraint.kind === "barrier-locked") {
    return `${conciseTarget ?? "Barrier"} · position locked`;
  }
  if (constraint.kind === "ground-condition") {
    return `${conciseTarget ?? "Ground condition"} · truck access locked`;
  }
  return `${conciseTarget ?? "No-truck area"} · locked`;
}

function RouteLayer({
  model,
  viewMode,
  selectedObjectId,
  reducedMotion,
  onSelectObject,
}: SceneLayerProps) {
  return (
    <group>
      {model.routes
        .filter((route) => routeIsVisible(route, viewMode))
        .map((route) => {
          const color = routeColor(route);
          const selected = selectedObjectId === route.id;
          const points = route.points.map((point) =>
            toVector3(point, route.layer === "live" ? 0.27 : 0.22),
          );
          const arrows = route.points.slice(1).map((point, index) => {
            const from = route.points[index] ?? point;
            return {
              point: [(from[0] + point[0]) / 2, (from[1] + point[1]) / 2] as const,
              heading: Math.atan2(point[0] - from[0], point[1] - from[1]),
            };
          });

          if (points.length < 2) return null;

          return (
            <group
              key={`${route.layer}-${route.id}`}
              onClick={(event) =>
                selectObject(event, onSelectObject, route.id, "route", route.label)
              }
            >
              <Line
                points={points}
                color={color}
                lineWidth={selected ? 11 : route.layer === "live" ? 7 : 9}
                transparent
                opacity={route.layer === "live" ? 0.72 : 0.45}
                dashed={route.layer !== "live"}
                dashSize={0.72}
                gapSize={0.38}
                depthTest={false}
              />
              <Line
                points={points.map(([x, y, z]) => [x, y + 0.02, z])}
                color={selected ? "#fff7ad" : color}
                lineWidth={selected ? 3.8 : 2.2}
                dashed={route.layer !== "live"}
                dashSize={0.7}
                gapSize={0.4}
                depthTest={false}
              />
              {arrows.map((arrow, index) => (
                <RouteIntentArrow
                  key={`${route.id}-arrow-${index}`}
                  point={arrow.point}
                  heading={arrow.heading}
                  color={color}
                  reducedMotion={reducedMotion}
                  delay={index * 0.8}
                />
              ))}
              {route.reversingSegments?.map((segmentIndex) => {
                const point = route.points[segmentIndex + 1];
                if (!point) return null;
                return (
                  <Html
                    key={`${route.layer}-${route.id}-reverse-${segmentIndex}`}
                    center
                    position={toVector3(point, 0.78)}
                    zIndexRange={[3, 1]}
                  >
                    <div
                      className="site-scene-marker site-scene-marker--reverse"
                      title="Reversing segment"
                    >
                      R
                    </div>
                  </Html>
                );
              })}
            </group>
          );
        })}
    </group>
  );
}

function BarrierLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.barriers.map((barrier) => {
        const selected = selectedObjectId === barrier.id;
        const segments = barrier.path.slice(1).flatMap((end, index) => {
          const start = barrier.path[index];
          if (!start) return [];
          return [
            {
              id: `${barrier.id}-segment-${index}`,
              start,
              end,
              center: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] as const,
              length: Math.hypot(end[0] - start[0], end[1] - start[1]),
              rotation: Math.atan2(end[0] - start[0], end[1] - start[1]),
            },
          ];
        });
        return (
          <group
            key={barrier.id}
            onClick={(event) =>
              selectObject(event, onSelectObject, barrier.id, "barrier", barrier.label)
            }
          >
            <Line
              points={barrier.path.map((point) => toVector3(point, 0.17))}
              color={selected ? "#fff1a3" : COLORS.barrier}
              lineWidth={selected ? 4 : 2}
              transparent
              opacity={selected ? 0.85 : 0.62}
              depthWrite={false}
            />
            {segments.map((segment) => (
              <group
                key={segment.id}
                position={toVector3(segment.center)}
                rotation={[0, segment.rotation, 0]}
              >
                <mesh receiveShadow position={[0, 0.08, 0]}>
                  <boxGeometry
                    args={[segment.length, 0.025, Math.max(0.18, barrier.clearance * 2)]}
                  />
                  <meshStandardMaterial
                    color={COLORS.barrier}
                    transparent
                    opacity={selected ? 0.22 : 0.1}
                    depthWrite={false}
                  />
                </mesh>
                {[-segment.length / 2, segment.length / 2].map((x) => (
                  <group key={x} position={[x, 0, 0]}>
                    <mesh castShadow position={[0, 0.52, 0]}>
                      <boxGeometry args={[0.16, 1, 0.16]} />
                      <meshStandardMaterial color="#5a5146" />
                    </mesh>
                    <mesh castShadow position={[0, 0.08, 0]}>
                      <boxGeometry args={[0.72, 0.12, 0.46]} />
                      <meshStandardMaterial color="#4a4742" />
                    </mesh>
                  </group>
                ))}
                <mesh castShadow position={[0, 0.65, 0]}>
                  <boxGeometry args={[segment.length, 0.42, 0.14]} />
                  <meshStandardMaterial
                    color={selected ? "#fff1a3" : COLORS.barrier}
                    emissive={selected ? COLORS.barrier : "#000000"}
                    emissiveIntensity={selected ? 0.55 : 0}
                  />
                </mesh>
              </group>
            ))}
          </group>
        );
      })}
    </group>
  );
}

function CraneLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  const crane = model.crane;
  const selected = selectedObjectId === crane.id;
  const markerHeight = Math.max(3.8, Math.min(6.5, crane.exclusionRadius * 0.82));
  const pourCenter = model.zones.find((zone) => zone.kind === "pour")?.center ?? crane.position;
  const jibDelta: SiteCoordinate = [
    pourCenter[0] - crane.position[0],
    pourCenter[1] - crane.position[1],
  ];
  const jibLength = Math.max(4, Math.hypot(...jibDelta));
  const jibHeading = Math.atan2(jibDelta[0], jibDelta[1]);
  const circle = useMemo(
    () =>
      Array.from({ length: 65 }, (_, index) => {
        const angle = (index / 64) * Math.PI * 2;
        return [
          crane.position[0] + Math.cos(angle) * crane.exclusionRadius,
          0.25,
          crane.position[1] + Math.sin(angle) * crane.exclusionRadius,
        ] as const;
      }),
    [crane.exclusionRadius, crane.position],
  );

  return (
    <group>
      <mesh position={toVector3(crane.position, 0.08)} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[crane.exclusionRadius - 0.28, crane.exclusionRadius, 64]} />
        <meshBasicMaterial
          color={COLORS.baseline}
          transparent
          opacity={0.18}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <Line
        points={circle}
        color={COLORS.baseline}
        dashed
        dashSize={0.55}
        gapSize={0.32}
        lineWidth={2.1}
      />
      <group
        position={toVector3(crane.position)}
        onClick={(event) => selectObject(event, onSelectObject, crane.id, "crane", crane.label)}
      >
        <mesh castShadow position={[0, markerHeight / 2, 0]}>
          <boxGeometry args={[0.72, markerHeight, 0.72]} />
          <meshStandardMaterial
            color={selected ? "#fff09e" : "#d7a933"}
            emissive={selected ? "#d7a933" : "#000000"}
            emissiveIntensity={selected ? 0.5 : 0}
            wireframe
          />
        </mesh>
        {[0.22, 0.48, 0.74].map((heightFraction) => (
          <mesh key={heightFraction} castShadow position={[0, markerHeight * heightFraction, 0]}>
            <boxGeometry args={[1.18, 0.12, 1.18]} />
            <meshStandardMaterial color="#b98825" />
          </mesh>
        ))}
        <group rotation={[0, jibHeading, 0]}>
          <mesh castShadow position={[0, markerHeight - 0.25, jibLength / 2]}>
            <boxGeometry args={[0.24, 0.24, jibLength]} />
            <meshStandardMaterial color="#d7a933" />
          </mesh>
          <mesh castShadow position={[0, markerHeight - 0.25, -1.7]}>
            <boxGeometry args={[0.32, 0.3, 3.4]} />
            <meshStandardMaterial color="#b98825" />
          </mesh>
        </group>
        <Line
          points={[
            [0, markerHeight - 0.25, 0],
            [jibDelta[0], markerHeight - 0.25, jibDelta[1]],
            [jibDelta[0], 0.8, jibDelta[1]],
          ]}
          color="#b98825"
          lineWidth={1.2}
        />
        <Html center position={[0, markerHeight + 1.05, 0]} zIndexRange={[3, 1]}>
          <div
            className={selected ? "site-scene-label" : "site-scene-marker site-scene-marker--pill"}
            title={`${crane.label} · ${crane.exclusionRadiusMetres.toFixed(0)} m exclusion`}
          >
            {selected ? crane.label : `${crane.exclusionRadiusMetres.toFixed(0)} m`}
          </div>
        </Html>
      </group>
    </group>
  );
}

function MixerTruck({ color, selected }: { color: string; selected: boolean }) {
  return (
    <group>
      <mesh castShadow position={[0, 0.45, 0]}>
        <boxGeometry args={[1.45, 0.55, 3.15]} />
        <meshStandardMaterial color="#333a38" roughness={0.72} />
      </mesh>
      <mesh castShadow position={[0, 1.1, -1.05]}>
        <boxGeometry args={[1.35, 1.1, 1.05]} />
        <meshStandardMaterial
          color={selected ? "#fff09e" : color}
          emissive={selected ? color : "#000000"}
          emissiveIntensity={selected ? 0.7 : 0}
          roughness={0.55}
        />
      </mesh>
      <mesh castShadow position={[0, 1.2, 0.45]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.68, 0.88, 1.65, 16]} />
        <meshStandardMaterial color="#d7d5cd" roughness={0.6} />
      </mesh>
      {[-0.82, 0.92].flatMap((z) =>
        [-0.76, 0.76].map((x) => (
          <mesh key={`${x}-${z}`} castShadow position={[x, 0.38, z]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.34, 0.34, 0.22, 14]} />
            <meshStandardMaterial color="#1d2321" />
          </mesh>
        )),
      )}
    </group>
  );
}

function VehicleLayer({ model, timeline, selectedObjectId, onSelectObject }: SceneLayerProps) {
  const pump = model.vehicles.find((vehicle) => vehicle.kind === "pump-truck");
  const pour = model.zones.find((zone) => zone.kind === "pour");
  return (
    <group>
      {pump?.position && pour ? (
        <Line
          points={[
            toVector3(pump.position, 1.65),
            [(pump.position[0] + pour.center[0]) / 2, 3.3, (pump.position[1] + pour.center[1]) / 2],
            toVector3(pour.center, 0.72),
          ]}
          color="#31a9c0"
          lineWidth={3}
        />
      ) : null}
      {model.vehicles.map((vehicle) => {
        if (
          vehicle.state === "approaching" &&
          vehicle.startMinute !== undefined &&
          timeline.currentMinute < vehicle.startMinute
        ) {
          return null;
        }
        const route = vehicle.routeId
          ? model.routes.find((item) => item.id === vehicle.routeId && item.layer === "live")
          : undefined;
        const routePosition = actorPositionAtMinute(
          route,
          timeline.currentMinute,
          vehicle.startMinute,
          vehicle.endMinute,
        );
        const position = vehicle.position ?? routePosition?.position;
        if (!position) return null;
        const heading = vehicle.heading ?? routePosition?.heading ?? 0;
        const selected = selectedObjectId === vehicle.id;
        const color =
          vehicle.state === "held"
            ? COLORS.baseline
            : vehicle.affected
              ? COLORS.conflict
              : "#e8c84d";

        return (
          <group
            key={vehicle.id}
            position={toVector3(position, 0.1)}
            rotation={[0, heading, 0]}
            onClick={(event) =>
              selectObject(event, onSelectObject, vehicle.id, "truck", vehicle.label)
            }
          >
            {vehicle.kind === "concrete-truck" ? (
              <MixerTruck color={color} selected={selected} />
            ) : (
              <mesh castShadow position={[0, 0.7, 0]}>
                <boxGeometry
                  args={vehicle.kind === "pump-truck" ? [1.75, 1.2, 4.2] : [1.4, 1.1, 2.8]}
                />
                <meshStandardMaterial
                  color={selected ? "#fff09e" : color}
                  emissive={selected ? color : "#000000"}
                  emissiveIntensity={selected ? 0.6 : 0}
                />
              </mesh>
            )}
            {selected || vehicle.state === "queued" ? (
              <Html center position={[0, 2.35, 0]} zIndexRange={[3, 1]}>
                <div
                  className={`site-scene-label site-scene-label--actor${selected ? " is-selected" : " site-scene-label--persistent"}${vehicle.affected ? " is-affected" : ""}`}
                >
                  {vehicle.label}
                  {vehicle.state ? ` · ${vehicle.state}` : ""}
                </div>
              </Html>
            ) : null}
          </group>
        );
      })}
    </group>
  );
}

function CrewLayer({ model, timeline, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.crews.map((crew) => {
        const route = crew.routeId
          ? model.routes.find((item) => item.id === crew.routeId)
          : undefined;
        const routePosition = actorPositionAtMinute(
          route,
          timeline.currentMinute,
          crew.startMinute,
          crew.endMinute,
        );
        const position = crew.position ?? routePosition?.position;
        const selected = selectedObjectId === crew.id;
        const count = Math.max(1, Math.min(5, crew.headcount ?? 3));

        return (
          <group
            key={crew.id}
            position={toVector3(position)}
            onClick={(event) => selectObject(event, onSelectObject, crew.id, "crew", crew.label)}
          >
            {Array.from({ length: count }, (_, index) => {
              const row = Math.floor(index / 3);
              const column = index % 3;
              return (
                <group key={index} position={[(column - 1) * 0.42, 0, row * 0.44]}>
                  <mesh castShadow position={[0, 0.48, 0]}>
                    <capsuleGeometry args={[0.12, 0.42, 4, 8]} />
                    <meshStandardMaterial
                      color={crew.affected ? COLORS.conflict : COLORS.crew}
                      emissive={selected ? COLORS.crew : "#000000"}
                      emissiveIntensity={selected ? 0.65 : 0}
                    />
                  </mesh>
                  <mesh castShadow position={[0, 0.82, 0]}>
                    <sphereGeometry args={[0.16, 10, 8]} />
                    <meshStandardMaterial color="#f1bf59" />
                  </mesh>
                </group>
              );
            })}
            {selected ? (
              <Html center position={[0, 1.72, 0]} zIndexRange={[3, 1]}>
                <div
                  className={`site-scene-label site-scene-label--actor${crew.affected ? " is-affected" : ""}`}
                >
                  {crew.label} · {crew.headcount ?? count} people
                </div>
              </Html>
            ) : null}
          </group>
        );
      })}
    </group>
  );
}

function ConflictMarker({
  cluster,
  selected,
  expanded,
  reducedMotion,
  onSelect,
}: {
  cluster: SiteConflictCluster;
  selected: boolean;
  expanded: boolean;
  reducedMotion: boolean;
  onSelect: (event: ThreeEvent<MouseEvent>) => void;
}) {
  const ref = useRef<THREE.Mesh>(null);
  const active = cluster.activeCount > 0;
  const resolved = cluster.resolved;
  const muted = !active && !selected && !expanded;
  const conflict = cluster.primary;

  useFrame(({ clock }) => {
    if (!ref.current || reducedMotion || resolved) return;
    const pulse = 1 + Math.sin(clock.elapsedTime * 4.2) * 0.13;
    ref.current.scale.set(pulse, 1, pulse);
  });

  const color = resolved
    ? COLORS.proposal
    : conflict.severity === "critical"
      ? COLORS.conflict
      : COLORS.baseline;
  const outerRadius = Math.min(2.1, 0.92 + Math.log2(cluster.conflicts.length + 1) * 0.28);
  return (
    <group position={toVector3(cluster.position, 0.12)} onClick={onSelect}>
      <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.45, active || selected ? outerRadius * 1.2 : outerRadius, 32]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={resolved ? 0.16 : active ? 0.45 : muted ? 0.07 : 0.18}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <mesh position={[0, muted ? 0.18 : 0.38, 0]} scale={muted ? 0.55 : 1}>
        <cylinderGeometry args={[0.35, 0.62, 0.75, 8]} />
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={active ? 0.8 : muted ? 0.08 : 0.3}
          transparent={muted}
          opacity={muted ? 0.42 : 1}
        />
      </mesh>
      {expanded || selected ? (
        <Html center position={[0, 1.48, 0]} zIndexRange={[3, 1]}>
          <div
            className={`site-conflict-label${selected ? "" : " site-conflict-label--summary"}${resolved ? " is-resolved" : ""}`}
          >
            {selected ? (
              <>
                <span>
                  {resolved
                    ? `${cluster.conflicts.length} baseline hazard episode${cluster.conflicts.length === 1 ? "" : "s"} resolved`
                    : `${cluster.activeCount} active · ${cluster.criticalCount} critical`}
                </span>
                {conflict.label}
              </>
            ) : resolved ? (
              `${cluster.conflicts.length} resolved`
            ) : (
              `${cluster.activeCount} active · ${cluster.conflicts.length} episodes`
            )}
          </div>
        </Html>
      ) : active ? (
        <Html center position={[0, 1.05, 0]} zIndexRange={[3, 1]}>
          <div
            className={`site-conflict-count${resolved ? " is-resolved" : ""}`}
            title={`${cluster.conflicts.length} calculated hazard episodes`}
          >
            {cluster.conflicts.length}
          </div>
        </Html>
      ) : null}
    </group>
  );
}

function OverlayLayer({
  model,
  timeline,
  viewMode,
  selectedObjectId,
  reducedMotion,
  onSelectObject,
}: SceneLayerProps) {
  const conflictClusters = useMemo(
    () =>
      clusterVisibleConflicts(model.conflicts, timeline.currentMinute, viewMode, selectedObjectId),
    [model.conflicts, selectedObjectId, timeline.currentMinute, viewMode],
  );
  const selectedCluster = conflictClusters.find((cluster) =>
    cluster.conflicts.some((conflict) => conflict.id === selectedObjectId),
  );
  const expandedCluster =
    selectedCluster ??
    conflictClusters.find((cluster) => cluster.activeCount > 0 && !cluster.resolved) ??
    conflictClusters.find((cluster) => cluster.activeCount > 0);
  return (
    <group>
      {conflictClusters.map((cluster) => {
        const selected = cluster.conflicts.some((conflict) => conflict.id === selectedObjectId);
        return (
          <ConflictMarker
            key={cluster.id}
            cluster={cluster}
            selected={selected}
            expanded={cluster.id === expandedCluster?.id}
            reducedMotion={reducedMotion}
            onSelect={(event) =>
              selectObject(
                event,
                onSelectObject,
                cluster.primary.id,
                "conflict",
                cluster.primary.label,
              )
            }
          />
        );
      })}

      {model.constraints.map((constraint) => (
        <group
          key={constraint.id}
          position={toVector3(constraint.position, 0.18)}
          onClick={(event) =>
            selectObject(event, onSelectObject, constraint.id, "constraint", constraint.label)
          }
        >
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.85, 1.05, 6]} />
            <meshBasicMaterial
              color={COLORS.constraint}
              transparent
              opacity={0.78}
              side={THREE.DoubleSide}
            />
          </mesh>
          <Line
            points={[
              [-0.7, 0.05, -0.7],
              [0.7, 0.05, 0.7],
              [-0.7, 0.05, 0.7],
              [0.7, 0.05, -0.7],
            ]}
            color={COLORS.constraint}
            lineWidth={2.3}
          />
          <Html center position={[0, 1.1, 0]} zIndexRange={[3, 1]}>
            <div
              className={
                selectedObjectId === constraint.id
                  ? "site-constraint-label"
                  : "site-scene-marker site-scene-marker--constraint"
              }
              title={constraintCanvasLabel(model, constraint)}
            >
              {selectedObjectId === constraint.id ? constraintCanvasLabel(model, constraint) : "◆"}
            </div>
          </Html>
        </group>
      ))}

      {model.notes.map((note) => (
        <group
          key={note.id}
          position={toVector3(note.position, 0.2)}
          onClick={(event) => selectObject(event, onSelectObject, note.id, "note", note.label)}
        >
          <mesh position={[0, 0.72, 0]} rotation={[0, Math.PI / 4, 0]}>
            <boxGeometry args={[0.65, 0.65, 0.65]} />
            <meshStandardMaterial
              color={
                note.tone === "caution"
                  ? COLORS.baseline
                  : note.tone === "decision"
                    ? COLORS.constraint
                    : "#f2e7bd"
              }
              emissive={selectedObjectId === note.id ? "#f6d65e" : "#000000"}
              emissiveIntensity={selectedObjectId === note.id ? 0.7 : 0}
            />
          </mesh>
          <Line
            points={[
              [0, 0.1, 0],
              [0, 0.52, 0],
            ]}
            color="#4c4b44"
            lineWidth={1.4}
          />
          <Html center position={[0, 1.65, 0]} zIndexRange={[3, 1]}>
            <div
              className={
                selectedObjectId === note.id
                  ? "site-note-label"
                  : "site-scene-marker site-scene-marker--note"
              }
              title={note.label}
            >
              {selectedObjectId === note.id ? (
                <>
                  <span>Spatial note{note.locked ? " · locked" : ""}</span>
                  {note.label}
                </>
              ) : (
                "N"
              )}
            </div>
          </Html>
        </group>
      ))}

      {model.uncertainties.map((uncertainty) => (
        <group
          key={uncertainty.id}
          position={toVector3(uncertainty.position, 0.25)}
          onClick={(event) =>
            selectObject(event, onSelectObject, uncertainty.id, "uncertainty", uncertainty.label)
          }
        >
          <mesh position={[0, 0.72, 0]} rotation={[0, Math.PI / 4, Math.PI / 4]}>
            <octahedronGeometry args={[0.48]} />
            <meshStandardMaterial
              color="#f1d974"
              emissive={selectedObjectId === uncertainty.id ? "#f1d974" : "#000000"}
              emissiveIntensity={selectedObjectId === uncertainty.id ? 0.7 : 0.2}
              wireframe
            />
          </mesh>
          <Html center position={[0, 1.45, 0]} zIndexRange={[3, 1]}>
            <div
              className={
                selectedObjectId === uncertainty.id
                  ? "site-uncertainty-label"
                  : "site-scene-marker site-scene-marker--uncertainty"
              }
              title={`${uncertainty.label} · ${Math.round(uncertainty.confidence * 100)}% confidence`}
            >
              {selectedObjectId === uncertainty.id
                ? `? ${uncertainty.label} · ${Math.round(uncertainty.confidence * 100)}%`
                : "?"}
            </div>
          </Html>
        </group>
      ))}
    </group>
  );
}

function SceneContents(props: SiteSceneProps) {
  const target =
    props.focusRequest?.lookAt ??
    objectPosition(props.model, props.focusRequest?.targetId) ??
    ([0, 0] as const);

  return (
    <>
      <color attach="background" args={["#d9e0dc"]} />
      <fog attach="fog" args={["#d9e0dc", 42, 86]} />
      <ambientLight intensity={1.45} />
      <hemisphereLight args={["#f7f3e8", "#736c5f", 1.55]} />
      <directionalLight
        castShadow
        color="#fff0cf"
        intensity={2.5}
        position={[18, 30, 15]}
        shadow-mapSize={[2048, 2048]}
        shadow-camera-far={70}
        shadow-camera-left={-34}
        shadow-camera-right={34}
        shadow-camera-top={30}
        shadow-camera-bottom={-30}
      />

      <CameraDirector
        model={props.model}
        request={props.focusRequest}
        reducedMotion={props.reducedMotion}
      />
      <OrbitControls
        key={props.focusRequest?.id ?? "site-overview"}
        makeDefault
        target={[target[0], 0.5, target[1]]}
        enableDamping={!props.reducedMotion}
        dampingFactor={0.08}
        enableRotate
        minPolarAngle={Math.PI / 5.5}
        maxPolarAngle={Math.PI / 2.45}
        minAzimuthAngle={-Math.PI * 0.8}
        maxAzimuthAngle={Math.PI * 0.8}
        minZoom={4}
        maxZoom={40}
        screenSpacePanning={false}
      />

      <SiteBoundaryLayer {...props} />
      <GroundRegionLayer {...props} />
      <NotePlacementSurface
        boundary={props.model.boundary}
        enabled={Boolean(props.notePlacementEnabled)}
        onPlaceNote={props.onPlaceNote}
      />
      <ZoneLayer {...props} />
      <RouteLayer {...props} />
      <GateLayer {...props} />
      <BarrierLayer {...props} />
      <CraneLayer {...props} />
      <VehicleLayer {...props} />
      <CrewLayer {...props} />
      <OverlayLayer {...props} />
    </>
  );
}

export function SiteScene(props: SiteSceneProps) {
  const supportsWebGl = useMemo(() => browserSupportsWebGl(), []);

  if (!supportsWebGl) {
    return (
      <div className="site-workspace__webgl-fallback" role="status">
        <strong>Spatial view unavailable in this browser.</strong>
        <span>WebGL is required. The structured live site index remains available below.</span>
      </div>
    );
  }

  return (
    <Canvas
      className="site-workspace__canvas"
      orthographic
      frameloop={props.reducedMotion ? "demand" : "always"}
      shadows="basic"
      dpr={SITE_CANVAS_DPR}
      camera={SITE_CANVAS_CAMERA}
      gl={SITE_CANVAS_GL}
      fallback={
        <div className="site-workspace__webgl-fallback" role="status">
          The spatial view needs WebGL. The complete site object list remains available below.
        </div>
      }
      onPointerMissed={() =>
        props.onSelectObject?.({ id: "site", kind: "structure", label: props.model.siteName })
      }
    >
      <SceneContents {...props} />
    </Canvas>
  );
}
