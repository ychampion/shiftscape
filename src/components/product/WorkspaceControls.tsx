import type { ChangeEvent } from "react";

import type {
  DecisionAction,
  DecisionRailModel,
  MetricComparisonItem,
  MetricComparisonModel,
  StaleProposalModel,
  TimelineModel,
} from "./types";

function metricText(metric: MetricComparisonItem["baseline"]): string {
  return metric.unit ? `${metric.value} ${metric.unit}` : metric.value;
}

export function DecisionRail({
  model,
  showAction = true,
}: {
  readonly model: DecisionRailModel;
  readonly showAction?: boolean;
}) {
  return (
    <aside className="ss-decision-rail" aria-labelledby="ss-decision-title">
      <div className="ss-decision-rail__outcome" data-tone={model.outcomeTone}>
        <span className="ss-kicker">{model.eyebrow}</span>
        <h2 id="ss-decision-title">{model.outcomeLabel}</h2>
        <p>{model.outcomeSummary}</p>
      </div>

      <dl className="ss-decision-signals" aria-label="Current planning signals">
        {model.signals.map((signal) => (
          <div key={signal.id} data-tone={signal.tone}>
            <dt>{signal.label}</dt>
            <dd>{signal.value}</dd>
          </div>
        ))}
      </dl>

      {showAction ? (
        <section className="ss-next-action" aria-labelledby="ss-next-action-title">
          <span className="ss-kicker">Next action</span>
          <h3 id="ss-next-action-title">{model.nextAction.label}</h3>
          <p>{model.nextAction.detail}</p>
          <button
            id={model.nextAction.controlId}
            type="button"
            className="ss-button ss-button--primary ss-button--wide"
            onClick={model.nextAction.onAction}
            disabled={model.nextAction.disabled || model.nextAction.pending}
            aria-busy={model.nextAction.pending}
          >
            {model.nextAction.pending ? "Working…" : model.nextAction.label}
          </button>
        </section>
      ) : null}
    </aside>
  );
}

export function StaleProposalNotice({ model }: { readonly model: StaleProposalModel }) {
  return (
    <section className="ss-stale-proposal" role="alert" aria-labelledby="ss-stale-proposal-title">
      <div className="ss-stale-proposal__icon" aria-hidden="true">
        ×
      </div>
      <div className="ss-stale-proposal__body">
        <span className="ss-kicker">Proposal rejected by revision guard</span>
        <h2 id="ss-stale-proposal-title">The site changed. This plan cannot run.</h2>
        <p>{model.rejectionSummary}</p>
        <div className="ss-stale-proposal__revision" aria-label="Stale revision comparison">
          <span>{model.proposalLabel}</span>
          <strong>W{model.proposalWorldRevision}</strong>
          <span aria-hidden="true">→</span>
          <span>Live world</span>
          <strong>W{model.currentWorldRevision}</strong>
        </div>
        <p className="ss-stale-proposal__change">
          <span aria-hidden="true">⌖</span> {model.changedRealityLabel}
        </p>
        <div className="ss-stale-proposal__actions">
          <button
            type="button"
            className="ss-button ss-button--critical"
            onClick={model.onReadWorldAndReplan}
            disabled={model.pending}
            aria-busy={model.pending}
          >
            {model.pending ? "Reading live world…" : model.replanLabel}
          </button>
          <button
            type="button"
            className="ss-button ss-button--quiet-inverse"
            onClick={model.onInspectWorldChange}
          >
            Inspect world change
          </button>
        </div>
      </div>
    </section>
  );
}

export function MetricComparisonStrip({ model }: { readonly model: MetricComparisonModel }) {
  const essentialIds = new Set(["conflicts", "conflict-count", "blockage", "queue", "volume"]);
  const essentialItems = model.items.filter((item) => essentialIds.has(item.id));
  const secondaryItems = model.items.filter((item) => !essentialIds.has(item.id));
  const visibleItems = [...essentialItems, ...secondaryItems].slice(0, 4);

  if (!model.proposalAvailable) {
    return (
      <section
        className="ss-metric-strip ss-metric-strip--baseline"
        aria-labelledby="ss-metric-strip-title"
      >
        <div className="ss-metric-strip__legend">
          <h2 id="ss-metric-strip-title">Opening baseline</h2>
          <span>
            <i className="ss-metric-key ss-metric-key--baseline" aria-hidden="true" />
            {model.baselineLabel}
          </span>
          <small>Candidate comparison appears after the agent rehearses a ghost plan.</small>
        </div>
        <div className="ss-baseline-metrics" aria-label="Opening rehearsal metrics">
          {visibleItems.map((item) => (
            <article key={item.id}>
              <h3>{item.label}</h3>
              <strong aria-label={item.baseline.accessibleLabel ?? metricText(item.baseline)}>
                {item.baseline.value}
                {item.baseline.unit ? <small>{item.baseline.unit}</small> : null}
              </strong>
            </article>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="ss-metric-strip" aria-labelledby="ss-metric-strip-title">
      <div className="ss-metric-strip__legend">
        <h2 id="ss-metric-strip-title">Rehearsal comparison</h2>
        <span>
          <i className="ss-metric-key ss-metric-key--baseline" aria-hidden="true" />
          {model.baselineLabel}
        </span>
        <span>
          <i className="ss-metric-key ss-metric-key--proposal" aria-hidden="true" />
          {model.proposalLabel}
        </span>
      </div>

      <div className="ss-metric-strip__scroller" tabIndex={0} aria-label="Simulation metrics">
        {visibleItems.map((item) => (
          <article className="ss-metric" data-trend={item.trend} key={item.id}>
            <h3>{item.label}</h3>
            <div className="ss-metric__values">
              <span
                className="ss-metric__baseline"
                aria-label={
                  item.baseline.accessibleLabel ??
                  `${model.baselineLabel}: ${metricText(item.baseline)}`
                }
              >
                {item.baseline.value}
                {item.baseline.unit ? <small>{item.baseline.unit}</small> : null}
              </span>
              <span aria-hidden="true">→</span>
              <strong
                aria-label={
                  item.proposal.accessibleLabel ??
                  `${model.proposalLabel}: ${metricText(item.proposal)}`
                }
              >
                {item.proposal.value}
                {item.proposal.unit ? <small>{item.proposal.unit}</small> : null}
              </strong>
            </div>
            <span className="ss-metric__delta">{item.deltaLabel}</span>
          </article>
        ))}
      </div>
    </section>
  );
}

export function TimelineControls({
  model,
  action,
}: {
  readonly model: TimelineModel;
  readonly action?: DecisionAction;
}) {
  const handleSeek = (event: ChangeEvent<HTMLInputElement>) => {
    model.onSeek(Number(event.currentTarget.value));
  };

  const handleSpeed = (event: ChangeEvent<HTMLSelectElement>) => {
    model.onSpeedChange(Number(event.currentTarget.value));
  };

  return (
    <section className="ss-timeline" aria-label="Synchronized site rehearsal timeline">
      <div className="ss-timeline__transport">
        <button
          type="button"
          className="ss-icon-button"
          onClick={model.onStepBackward}
          aria-label="Step rehearsal backward"
        >
          <span aria-hidden="true">‹|</span>
        </button>
        <button
          type="button"
          className="ss-timeline__play"
          onClick={model.onPlayPause}
          aria-label={model.isPlaying ? "Pause rehearsal" : "Play rehearsal"}
          aria-pressed={model.isPlaying}
        >
          <span aria-hidden="true">{model.isPlaying ? "Ⅱ" : "▶"}</span>
          <span>{model.isPlaying ? "Pause" : "Rehearse"}</span>
        </button>
        <button
          type="button"
          className="ss-icon-button"
          onClick={model.onStepForward}
          aria-label="Step rehearsal forward"
        >
          <span aria-hidden="true">|›</span>
        </button>
      </div>

      <div className="ss-timeline__scrubber">
        <div className="ss-timeline__labels" aria-hidden="true">
          <span>{model.startLabel}</span>
          <strong>{model.currentLabel}</strong>
          <span>{model.endLabel}</span>
        </div>
        <input
          type="range"
          min={model.minimum}
          max={model.maximum}
          step={model.step}
          value={model.current}
          onChange={handleSeek}
          aria-label="Rehearsal time"
          aria-valuetext={model.ariaValueText}
        />
      </div>

      <label className="ss-timeline__speed">
        <span>Speed</span>
        <select value={model.speed} onChange={handleSpeed}>
          {model.speedOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {action ? (
        <button
          id={action.controlId}
          type="button"
          className="ss-button ss-button--primary ss-timeline__action"
          onClick={action.onAction}
          disabled={action.disabled || action.pending}
          aria-busy={action.pending}
        >
          <span>{action.pending ? "Working…" : action.label}</span>
          <span aria-hidden="true">→</span>
        </button>
      ) : null}
    </section>
  );
}
