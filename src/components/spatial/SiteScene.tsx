/* eslint-disable react-hooks/immutability -- R3F camera choreography is intentionally imperative inside the render loop. */
import { Html, Line, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { actorPositionAtMinute } from "./site-geometry";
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
  asphalt: "#2d3433",
  barrier: "#d65f2d",
  baseline: "#e59738",
  concrete: "#b8b5aa",
  concreteLight: "#d9d5c8",
  conflict: "#d94b34",
  constraint: "#743b86",
  crew: "#344fc2",
  emergency: "#50775f",
  live: "#1b6a5b",
  proposal: "#31a9c0",
  sidewalk: "#dad4c6",
  soil: "#a8926f",
  staging: "#b6a672",
  structure: "#7c807a",
  washout: "#668392",
} as const;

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

  const positioned = [
    ...model.gates.map((item) => ({ id: item.id, point: item.position })),
    ...model.zones.map((item) => ({ id: item.id, point: item.center })),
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

function CameraDirector({
  model,
  request,
  reducedMotion,
}: {
  model: SpatialSiteModel;
  request?: SiteFocusRequest | undefined;
  reducedMotion: boolean;
}) {
  const { camera } = useThree();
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
    if (!request || !(camera instanceof THREE.OrthographicCamera)) return;

    const focus = request.lookAt ?? objectPosition(model, request.targetId) ?? ([0, 0] as const);
    const target = new THREE.Vector3(focus[0], 0.5, focus[1]);
    const fallbackPosition: readonly [number, number, number] = [focus[0] + 15, 24, focus[1] + 18];
    const toPosition = new THREE.Vector3(...(request.cameraPosition ?? fallbackPosition));
    const toZoom = request.zoom ?? 61;

    if (reducedMotion) {
      camera.position.copy(toPosition);
      camera.zoom = toZoom;
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      motion.current = null;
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
  }, [camera, model, reducedMotion, request]);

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

function StaticSite({
  selectedObjectId,
  onSelectObject,
}: Pick<SceneLayerProps, "selectedObjectId" | "onSelectObject">) {
  const structureSelected = selectedObjectId === "east-wing-structure";
  const gridLines = useMemo(() => Array.from({ length: 8 }, (_, index) => -9 + index * 3), []);

  return (
    <group>
      <mesh receiveShadow position={[0, -0.25, 0]}>
        <boxGeometry args={[62, 0.4, 46]} />
        <meshStandardMaterial color={COLORS.soil} roughness={0.94} />
      </mesh>

      <mesh receiveShadow position={[31, -0.08, 0]}>
        <boxGeometry args={[8, 0.28, 52]} />
        <meshStandardMaterial color={COLORS.asphalt} roughness={0.88} />
      </mesh>
      {[-1, 0, 1].map((offset) => (
        <Line
          key={offset}
          points={[
            [31 + offset * 2.5, 0.08, -25],
            [31 + offset * 2.5, 0.08, 25],
          ]}
          color={offset === 0 ? "#d6b64c" : "#6d7471"}
          dashed
          dashSize={0.8}
          gapSize={0.65}
          lineWidth={offset === 0 ? 1.8 : 1}
        />
      ))}

      <mesh receiveShadow position={[26.1, 0.08, 0]}>
        <boxGeometry args={[2.4, 0.18, 46]} />
        <meshStandardMaterial color={COLORS.sidewalk} roughness={0.9} />
      </mesh>
      <Line
        points={[
          [24.9, 0.19, -23],
          [24.9, 0.19, 23],
        ]}
        color="#f0ece2"
        lineWidth={2}
      />

      <group
        position={[2, 0, 0]}
        onClick={(event) =>
          selectObject(
            event,
            onSelectObject,
            "east-wing-structure",
            "structure",
            "East wing structure",
          )
        }
      >
        <mesh castShadow receiveShadow position={[0, 0.18, -3.2]}>
          <boxGeometry args={[22, 0.45, 12.5]} />
          <meshStandardMaterial
            color={structureSelected ? "#d5c274" : COLORS.concreteLight}
            emissive={structureSelected ? "#5c4a12" : "#000000"}
            emissiveIntensity={structureSelected ? 0.35 : 0}
            roughness={0.82}
          />
        </mesh>

        {gridLines.map((x) => (
          <group key={x}>
            {[-7.5, -3.5, 0.5].map((z) => (
              <mesh key={`${x}-${z}`} castShadow position={[x, 1.8, z]}>
                <boxGeometry args={[0.38, 3.2, 0.38]} />
                <meshStandardMaterial color={COLORS.structure} roughness={0.74} />
              </mesh>
            ))}
          </group>
        ))}

        <mesh castShadow receiveShadow position={[-5.7, 1.75, -4.7]}>
          <boxGeometry args={[3.5, 3.1, 3.6]} />
          <meshStandardMaterial color="#8f9690" roughness={0.8} />
        </mesh>
        <mesh castShadow receiveShadow position={[5.4, 1.2, -2.3]}>
          <boxGeometry args={[3, 2.1, 4]} />
          <meshStandardMaterial color="#939992" roughness={0.8} />
        </mesh>

        {[-7.5, -4.5, -1.5, 1.5, 4.5, 7.5].map((x) => (
          <Line
            key={`deck-x-${x}`}
            points={[
              [x, 0.46, -9.2],
              [x, 0.46, 2.8],
            ]}
            color="#87877f"
            lineWidth={0.7}
          />
        ))}
        {[-8, -5, -2, 1].map((z) => (
          <Line
            key={`deck-z-${z}`}
            points={[
              [-10.7, 0.47, z],
              [10.7, 0.47, z],
            ]}
            color="#87877f"
            lineWidth={0.7}
          />
        ))}

        <Html center position={[0, 3.8, -7.2]} transform distanceFactor={16}>
          <div className="site-scene-label site-scene-label--structure">
            East wing · Level 02 pour
          </div>
        </Html>
      </group>

      <mesh receiveShadow position={[-10.5, 0.07, -12.5]}>
        <boxGeometry args={[7, 0.16, 12.5]} />
        <meshStandardMaterial color="#8aa38e" roughness={0.9} />
      </mesh>
      {[-17, -14, -11, -8].map((z) => (
        <mesh
          key={`emergency-chevron-${z}`}
          position={[-10.5, 0.18, z]}
          rotation={[0, Math.PI / 4, 0]}
        >
          <boxGeometry args={[0.15, 0.04, 3.4]} />
          <meshBasicMaterial color="#dae7d9" />
        </mesh>
      ))}
      <Html center position={[-10.5, 0.7, -12.5]} transform distanceFactor={17}>
        <div className="site-scene-label site-scene-label--emergency">
          Emergency access · keep clear
        </div>
      </Html>
    </group>
  );
}

function NotePlacementSurface({
  enabled,
  onPlaceNote,
}: {
  enabled: boolean;
  onPlaceNote?: ((position: SiteCoordinate) => void) | undefined;
}) {
  return (
    <mesh
      position={[0, 0.31, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      onClick={(event) => {
        if (!enabled || !onPlaceNote) return;
        event.stopPropagation();
        onPlaceNote([event.point.x, event.point.z]);
      }}
    >
      <planeGeometry args={[62, 46]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

function ZoneLayer({ model, selectedObjectId, onSelectObject }: SceneLayerProps) {
  return (
    <group>
      {model.zones
        .filter((zone) => zone.kind !== "site-boundary")
        .map((zone) => {
          const selected = selectedObjectId === zone.id;
          const color =
            zone.kind === "pour"
              ? COLORS.proposal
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
          return (
            <group
              key={zone.id}
              position={toVector3(zone.center, 0.13)}
              rotation={[0, zone.rotation ?? 0, 0]}
              onClick={(event) =>
                selectObject(event, onSelectObject, zone.id, "staging-zone", zone.label)
              }
            >
              <mesh receiveShadow>
                <boxGeometry args={[zone.size[0], 0.13, zone.size[1]]} />
                <meshStandardMaterial
                  color={color}
                  emissive={selected ? color : "#000000"}
                  emissiveIntensity={selected ? 0.5 : 0}
                  transparent
                  opacity={zone.locked ? 0.55 : 0.34}
                  depthWrite={false}
                />
              </mesh>
              <Line
                points={[
                  [-zone.size[0] / 2, 0.09, -zone.size[1] / 2],
                  [zone.size[0] / 2, 0.09, -zone.size[1] / 2],
                  [zone.size[0] / 2, 0.09, zone.size[1] / 2],
                  [-zone.size[0] / 2, 0.09, zone.size[1] / 2],
                  [-zone.size[0] / 2, 0.09, -zone.size[1] / 2],
                ]}
                color={selected ? "#fff4a5" : color}
                lineWidth={selected ? 3 : 1.5}
                dashed={zone.kind !== "pour"}
                dashSize={0.45}
                gapSize={0.28}
              />
              <Html center position={[0, 0.55, 0]} transform distanceFactor={17}>
                <div
                  className={`site-scene-label${zone.locked ? " site-scene-label--locked" : ""}`}
                >
                  {zone.label}
                </div>
              </Html>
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
            {[-1.75, 1.75].map((x) => (
              <mesh key={x} castShadow position={[x, 1, 0]}>
                <boxGeometry args={[0.3, 2, 0.3]} />
                <meshStandardMaterial color="#585f5a" roughness={0.7} />
              </mesh>
            ))}
            <group rotation={[0, closed ? 0 : -1.14, 0]} position={[-1.6, 0, 0]}>
              <mesh castShadow position={[1.6, 1.15, 0]}>
                <boxGeometry args={[3.2, 0.16, 0.16]} />
                <meshStandardMaterial
                  color={selected ? "#fff3a6" : gateColor}
                  emissive={selected ? gateColor : "#000000"}
                  emissiveIntensity={selected ? 0.7 : 0}
                />
              </mesh>
              <mesh castShadow position={[1.6, 0.35, 0]}>
                <boxGeometry args={[3.2, 0.16, 0.16]} />
                <meshStandardMaterial color={gateColor} />
              </mesh>
            </group>
            <Html center position={[0, 2.65, 0]} transform distanceFactor={16}>
              <div
                className={`site-scene-label site-scene-label--gate site-scene-label--${gate.status}`}
              >
                {gate.label} · {gate.status}
                {gate.locked ? " · locked" : ""}
              </div>
            </Html>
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
  if (mode === "live") return route.layer === "live";
  if (mode === "baseline") return route.layer === "baseline";
  if (mode === "proposal") return route.layer === "proposal";
  return route.layer === "baseline" || route.layer === "proposal";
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
              key={route.id}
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
                    key={`${route.id}-reverse-${segmentIndex}`}
                    center
                    position={toVector3(point, 0.78)}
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
        const length = barrier.length ?? 2.4;
        return (
          <group
            key={barrier.id}
            position={toVector3(barrier.position)}
            rotation={[0, barrier.rotation ?? 0, 0]}
            onClick={(event) =>
              selectObject(event, onSelectObject, barrier.id, "barrier", barrier.label)
            }
          >
            {[-length / 2 + 0.2, length / 2 - 0.2].map((x) => (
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
              <boxGeometry args={[length, 0.42, 0.14]} />
              <meshStandardMaterial
                color={selected ? "#fff1a3" : COLORS.barrier}
                emissive={selected ? COLORS.barrier : "#000000"}
                emissiveIntensity={selected ? 0.55 : 0}
              />
            </mesh>
            {[-0.75, -0.25, 0.25, 0.75].map((fraction) => (
              <mesh
                key={fraction}
                position={[fraction * (length / 2), 0.65, 0.08]}
                rotation={[0, 0, -0.65]}
              >
                <boxGeometry args={[0.18, 0.48, 0.02]} />
                <meshBasicMaterial color="#f8e6c2" />
              </mesh>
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
  const boomLength = crane.boomLength ?? 14;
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
        rotation={[0, crane.boomHeading ?? -0.45, 0]}
        onClick={(event) => selectObject(event, onSelectObject, crane.id, "crane", crane.label)}
      >
        <mesh castShadow position={[0, 3.6, 0]}>
          <boxGeometry args={[0.75, 7.2, 0.75]} />
          <meshStandardMaterial
            color={selected ? "#fff09e" : "#d7a933"}
            emissive={selected ? "#d7a933" : "#000000"}
            emissiveIntensity={selected ? 0.5 : 0}
            wireframe
          />
        </mesh>
        <mesh castShadow position={[boomLength / 2 - 0.5, 7.3, 0]}>
          <boxGeometry args={[boomLength, 0.32, 0.32]} />
          <meshStandardMaterial color="#d7a933" wireframe />
        </mesh>
        <mesh castShadow position={[-2.1, 7.25, 0]}>
          <boxGeometry args={[4.2, 0.6, 0.72]} />
          <meshStandardMaterial color="#a77a25" />
        </mesh>
        <mesh castShadow position={[1.1, 7, 0]}>
          <boxGeometry args={[1.35, 0.9, 1]} />
          <meshStandardMaterial color="#d8bc65" />
        </mesh>
        <Line
          points={[
            [boomLength - 1.1, 7.2, 0],
            [boomLength - 1.1, 1.1, 0],
          ]}
          color="#494b45"
          lineWidth={1.4}
        />
        <Html center position={[0, 8.5, 0]} transform distanceFactor={17}>
          <div className="site-scene-label site-scene-label--crane">
            {crane.label} · exclusion radius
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
  return (
    <group>
      {model.vehicles.map((vehicle) => {
        const route = vehicle.routeId
          ? model.routes.find((item) => item.id === vehicle.routeId)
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
            <Html center position={[0, 2.35, 0]} distanceFactor={16}>
              <div
                className={`site-scene-label site-scene-label--actor${vehicle.affected ? " is-affected" : ""}`}
              >
                {vehicle.label}
                {vehicle.state ? ` · ${vehicle.state}` : ""}
              </div>
            </Html>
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
        const position = routePosition?.position ?? crew.position;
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
            <Html center position={[0, 1.72, 0]} distanceFactor={16}>
              <div
                className={`site-scene-label site-scene-label--actor${crew.affected ? " is-affected" : ""}`}
              >
                {crew.label} · {crew.headcount ?? count} people
              </div>
            </Html>
          </group>
        );
      })}
    </group>
  );
}

function ConflictMarker({
  conflict,
  active,
  selected,
  resolved,
  reducedMotion,
  onSelect,
}: {
  conflict: SpatialSiteModel["conflicts"][number];
  active: boolean;
  selected: boolean;
  resolved: boolean;
  reducedMotion: boolean;
  onSelect: (event: ThreeEvent<MouseEvent>) => void;
}) {
  const ref = useRef<THREE.Mesh>(null);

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
  return (
    <group position={toVector3(conflict.position, 0.12)} onClick={onSelect}>
      <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.45, active || selected ? 1.65 : 1.2, 32]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={resolved ? 0.22 : active ? 0.45 : 0.18}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <mesh position={[0, 0.38, 0]}>
        <cylinderGeometry args={[0.35, 0.62, 0.75, 8]} />
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={active ? 0.8 : 0.3}
        />
      </mesh>
      <Html center position={[0, 1.48, 0]} distanceFactor={15}>
        <div className={`site-conflict-label${resolved ? " is-resolved" : ""}`}>
          <span>{resolved ? "Resolved in proposal" : conflict.severity}</span>
          {conflict.label}
        </div>
      </Html>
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
  return (
    <group>
      {model.conflicts.map((conflict) => {
        const active =
          timeline.currentMinute >= conflict.startMinute &&
          timeline.currentMinute <= conflict.endMinute;
        const resolved = Boolean(
          conflict.resolvedInProposal && (viewMode === "proposal" || viewMode === "compare"),
        );
        return (
          <ConflictMarker
            key={conflict.id}
            conflict={conflict}
            active={active}
            selected={selectedObjectId === conflict.id}
            resolved={resolved}
            reducedMotion={reducedMotion}
            onSelect={(event) =>
              selectObject(event, onSelectObject, conflict.id, "conflict", conflict.label)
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
          <Html center position={[0, 1.1, 0]} distanceFactor={15}>
            <div className="site-constraint-label">
              <span aria-hidden="true">◆</span> Locked · {constraint.label}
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
          <Html center position={[0, 1.65, 0]} distanceFactor={14}>
            <div className="site-note-label">
              <span>Spatial note{note.locked ? " · locked" : ""}</span>
              {note.label}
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
          <Html center position={[0, 1.45, 0]} distanceFactor={14}>
            <div className="site-uncertainty-label">
              ? {uncertainty.label} · {Math.round(uncertainty.confidence * 100)}%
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
        minZoom={35}
        maxZoom={95}
        screenSpacePanning={false}
      />

      <StaticSite selectedObjectId={props.selectedObjectId} onSelectObject={props.onSelectObject} />
      <NotePlacementSurface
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
  return (
    <Canvas
      className="site-workspace__canvas"
      orthographic
      shadows
      dpr={[1, 1.75]}
      camera={{ position: [27, 33, 35], zoom: 47, near: 0.1, far: 180 }}
      gl={{ antialias: true, alpha: false, powerPreference: "high-performance" }}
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
