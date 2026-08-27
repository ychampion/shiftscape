import type { CSSProperties } from "react";

import { minuteLabel } from "./site-geometry";
import type {
  SiteMetricSummary,
  SiteTimeline,
  SiteViewMode,
  SpatialSiteModel,
} from "./spatial-workspace.types";

export type SiteFocusPreset =
  "overview" | "active-conflict" | "gate-b" | "pour-zone" | "public-sidewalk";

interface SiteToolbarProps {
  model: SpatialSiteModel;
  timeline: SiteTimeline;
  viewMode: SiteViewMode;
  isPlaying?: boolean | undefined;
  onFocusPreset: (preset: SiteFocusPreset) => void;
  onTimelineChange?: ((minute: number) => void) | undefined;
  onPlaybackToggle?: (() => void) | undefined;
  onViewModeChange?: ((mode: SiteViewMode) => void) | undefined;
  compact?: boolean | undefined;
}

const modes: readonly { value: SiteViewMode; label: string }[] = [
  { value: "live", label: "Live plan" },
  { value: "baseline", label: "Baseline" },
  { value: "proposal", label: "Proposal" },
  { value: "compare", label: "Compare" },
];

const focusPresets: readonly { value: SiteFocusPreset; label: string }[] = [
  { value: "overview", label: "Site overview" },
  { value: "active-conflict", label: "Next hazard" },
  { value: "gate-b", label: "Gate B" },
  { value: "pour-zone", label: "Pour zone" },
  { value: "public-sidewalk", label: "Public walk" },
];

function MetricStrip({ metrics }: { metrics?: SiteMetricSummary | undefined }) {
  if (!metrics) return null;

  const minutes = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(1)}m`;

  return (
    <dl className="site-workspace__metrics" aria-label="Current rehearsal metrics">
      <div>
        <dt>Hazard episodes</dt>
        <dd>{metrics.conflicts}</dd>
      </div>
      <div>
        <dt>Blocked</dt>
        <dd>{minutes(metrics.blockageMinutes)}</dd>
      </div>
      <div>
        <dt>Reversing</dt>
        <dd>{metrics.reversingCount}</dd>
      </div>
      <div>
        <dt>Queue</dt>
        <dd>{minutes(metrics.queueMinutes)}</dd>
      </div>
      <div>
        <dt>Min clearance</dt>
        <dd>
          {metrics.minimumWorkerVehicleDistance === null
            ? "Clear"
            : `${metrics.minimumWorkerVehicleDistance.toFixed(1)}m`}
        </dd>
      </div>
      <div>
        <dt>Crane zone</dt>
        <dd>{metrics.craneZoneViolations}</dd>
      </div>
      <div>
        <dt>Turnaround</dt>
        <dd>{minutes(metrics.averageTruckTurnaroundMinutes)}</dd>
      </div>
    </dl>
  );
}

export function SiteToolbar({
  model,
  timeline,
  viewMode,
  isPlaying,
  onFocusPreset,
  onTimelineChange,
  onPlaybackToggle,
  onViewModeChange,
  compact = false,
}: SiteToolbarProps) {
  const progress =
    ((timeline.currentMinute - timeline.startMinute) /
      Math.max(1, timeline.endMinute - timeline.startMinute)) *
    100;

  return (
    <div
      className={`site-workspace__control-deck${compact ? " site-workspace__control-deck--compact" : ""}`}
    >
      <div className="site-workspace__mode-row">
        <div className="site-workspace__segmented-control" aria-label="Spatial comparison layer">
          {modes.map((mode) => (
            <button
              key={mode.value}
              type="button"
              className={viewMode === mode.value ? "is-active" : undefined}
              aria-pressed={viewMode === mode.value}
              disabled={!onViewModeChange}
              onClick={() => onViewModeChange?.(mode.value)}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <div className="site-workspace__focus-control" aria-label="Camera focus">
          <label htmlFor="site-camera-focus">Focus camera</label>
          <select
            id="site-camera-focus"
            defaultValue="overview"
            onChange={(event) => onFocusPreset(event.target.value as SiteFocusPreset)}
          >
            {focusPresets.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {compact ? null : (
        <div className="site-workspace__timeline-row">
          {onPlaybackToggle ? (
            <button
              type="button"
              className="site-workspace__playback-button"
              onClick={onPlaybackToggle}
              aria-label={isPlaying ? "Pause rehearsal" : "Play rehearsal"}
            >
              <span aria-hidden="true">{isPlaying ? "Ⅱ" : "▶"}</span>
            </button>
          ) : null}
          <div className="site-workspace__timecode" aria-live="polite">
            <span>{timeline.label ?? "Pour rehearsal"}</span>
            <strong>{minuteLabel(timeline.currentMinute)}</strong>
          </div>
          <label className="site-workspace__scrubber">
            <span className="visually-hidden">Rehearsal time</span>
            <input
              type="range"
              min={timeline.startMinute}
              max={timeline.endMinute}
              value={timeline.currentMinute}
              disabled={!onTimelineChange}
              onChange={(event) => onTimelineChange?.(Number(event.target.value))}
              style={
                {
                  "--timeline-progress": `${Math.max(0, Math.min(100, progress))}%`,
                } as CSSProperties
              }
            />
          </label>
          <div className="site-workspace__time-range" aria-hidden="true">
            <span>{minuteLabel(timeline.startMinute)}</span>
            <span>{minuteLabel(timeline.endMinute)}</span>
          </div>
        </div>
      )}

      {compact ? null : <MetricStrip metrics={model.metrics} />}
    </div>
  );
}
