import type { ChangeEvent } from "react";

import type { ApprovalModel, ConstraintEditorModel, ExactUndoModel } from "./types";

function LockMark({ locked }: { readonly locked: boolean }) {
  return (
    <span className="ss-lock-mark" data-locked={locked}>
      <span aria-hidden="true">{locked ? "▣" : "□"}</span>
      {locked ? "Locked constraint" : "Not locked"}
    </span>
  );
}

export function ConstraintEditor({ model }: { readonly model: ConstraintEditorModel }) {
  const handleBarrierChange = (event: ChangeEvent<HTMLInputElement>) => {
    model.barrier.onPositionChange(Number(event.currentTarget.value));
  };

  const handleNoteChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    model.spatialNote.onValueChange(event.currentTarget.value);
  };

  return (
    <aside className="ss-constraint-editor" aria-labelledby="ss-constraint-title">
      <header className="ss-panel-heading">
        <div>
          <span className="ss-kicker">Change physical reality</span>
          <h2 id="ss-constraint-title">Site constraints</h2>
        </div>
        <span className="ss-human-control">Human controls</span>
      </header>
      <p className="ss-constraint-editor__intro">
        A committed field edit becomes a locked constraint and advances the live world revision.
      </p>

      <fieldset className="ss-constraint-control" id={model.gateB.id}>
        <legend>{model.gateB.label}</legend>
        <p>{model.gateB.detail}</p>
        <div className="ss-segmented" aria-label={`${model.gateB.label} state`}>
          <button
            type="button"
            aria-pressed={model.gateB.state === "open"}
            onClick={() => model.gateB.onSetState("open")}
            disabled={model.gateB.locked || model.gateB.pending}
          >
            Open
          </button>
          <button
            type="button"
            aria-pressed={model.gateB.state === "closed"}
            onClick={() => model.gateB.onSetState("closed")}
            disabled={model.gateB.locked || model.gateB.pending}
          >
            Keep closed
          </button>
        </div>
        <LockMark locked={model.gateB.locked} />
      </fieldset>

      <fieldset className="ss-constraint-control" id={model.publicSidewalk.id}>
        <legend>{model.publicSidewalk.label}</legend>
        <p>{model.publicSidewalk.detail}</p>
        <div className="ss-segmented" aria-label={`${model.publicSidewalk.label} access`}>
          <button
            type="button"
            aria-pressed={model.publicSidewalk.access === "open"}
            onClick={() => model.publicSidewalk.onSetAccess("open")}
            disabled={model.publicSidewalk.locked || model.publicSidewalk.pending}
          >
            Keep open
          </button>
          <button
            type="button"
            aria-pressed={model.publicSidewalk.access === "closed"}
            onClick={() => model.publicSidewalk.onSetAccess("closed")}
            disabled={model.publicSidewalk.locked || model.publicSidewalk.pending}
          >
            Close access
          </button>
        </div>
        <LockMark locked={model.publicSidewalk.locked} />
      </fieldset>

      <fieldset className="ss-constraint-control" id={model.barrier.id}>
        <legend>{model.barrier.label}</legend>
        <p>{model.barrier.detail}</p>
        <label className="ss-range-label">
          <span>Barrier position</span>
          <strong>{model.barrier.positionLabel}</strong>
          <input
            type="range"
            min={model.barrier.minimum}
            max={model.barrier.maximum}
            step={model.barrier.step}
            value={model.barrier.value}
            onChange={handleBarrierChange}
            disabled={model.barrier.locked || model.barrier.pending}
            aria-label="Barrier position"
            aria-valuetext={model.barrier.positionLabel}
          />
        </label>
        <div className="ss-constraint-control__footer">
          <LockMark locked={model.barrier.locked} />
          <button
            type="button"
            className="ss-button ss-button--secondary"
            onClick={model.barrier.onCommitPosition}
            disabled={model.barrier.locked || model.barrier.pending}
          >
            {model.barrier.pending ? "Committing…" : "Commit position"}
          </button>
        </div>
      </fieldset>

      <fieldset className="ss-constraint-control" id={model.spatialNote.id}>
        <legend>{model.spatialNote.label}</legend>
        <p>{model.spatialNote.detail}</p>
        <label className="ss-note-field">
          <span>Field note</span>
          <textarea
            value={model.spatialNote.value}
            maxLength={model.spatialNote.maximumLength}
            rows={3}
            onChange={handleNoteChange}
            placeholder="Soft ground — no truck access"
            disabled={model.spatialNote.pending}
          />
          <small>
            {model.spatialNote.value.length}/{model.spatialNote.maximumLength}
          </small>
        </label>
        {model.spatialNote.isPlacing ? (
          <div className="ss-placement-state" role="status">
            <span>
              <i aria-hidden="true" /> {model.spatialNote.placementLabel}
            </span>
            <button
              type="button"
              className="ss-button ss-button--quiet"
              onClick={model.spatialNote.onCancelPlacement}
            >
              Cancel placement
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="ss-button ss-button--secondary ss-button--wide"
            onClick={model.spatialNote.onBeginPlacement}
            disabled={model.spatialNote.pending || model.spatialNote.value.trim().length === 0}
          >
            Place on site
          </button>
        )}
      </fieldset>
    </aside>
  );
}

export function ApprovalPanel({
  approval,
  exactUndo,
}: {
  readonly approval: ApprovalModel;
  readonly exactUndo: ExactUndoModel;
}) {
  const canApprove = approval.state === "ready";
  const approved = approval.state === "approved";

  return (
    <section className="ss-approval-panel" aria-labelledby="ss-approval-title">
      <header className="ss-panel-heading">
        <div>
          <span className="ss-kicker">Decision authority</span>
          <h2 id="ss-approval-title">Human review</h2>
        </div>
        <span className="ss-human-control">Human only</span>
      </header>

      <div className="ss-approval-panel__status" data-state={approval.state}>
        <span className="ss-status-dot" aria-hidden="true" />
        <div>
          <strong>{approval.statusLabel}</strong>
          <span>{approval.planLabel}</span>
        </div>
      </div>
      <p>{approval.summary}</p>

      <ul className="ss-approval-checklist" aria-label="Approval evidence">
        {approval.checklist.map((item) => (
          <li key={item}>
            <span aria-hidden="true">✓</span>
            {item}
          </li>
        ))}
      </ul>

      <p className="ss-planning-aid-note">
        <strong>Planning and rehearsal aid.</strong> Approval records a reviewed shift plan. It does
        not dispatch crews, operate equipment, or replace the superintendent’s authority.
      </p>

      {approved ? (
        <button
          type="button"
          className="ss-button ss-button--primary ss-button--wide"
          onClick={approval.onOpenBriefing}
        >
          Open shift briefing
        </button>
      ) : (
        <button
          type="button"
          className="ss-button ss-button--primary ss-button--wide"
          onClick={approval.onApprove}
          disabled={!canApprove}
          aria-describedby={!canApprove ? "ss-approval-blocked-reason" : undefined}
          aria-busy={approval.state === "approving"}
        >
          {approval.state === "approving" ? "Recording approval…" : "Approve rehearsed plan"}
        </button>
      )}

      {!canApprove && !approved ? (
        <p id="ss-approval-blocked-reason" className="ss-control-reason">
          {approval.disabledReason}
        </p>
      ) : null}
      {approved ? <p className="ss-approved-by">{approval.approvedByLabel}</p> : null}

      <div className="ss-exact-undo" data-available={exactUndo.available}>
        <div>
          <span className="ss-kicker">Guarded recovery</span>
          <strong>{exactUndo.label}</strong>
          <p>{exactUndo.detail}</p>
        </div>
        <button
          type="button"
          className="ss-button ss-button--quiet"
          onClick={exactUndo.onUndo}
          disabled={!exactUndo.available || exactUndo.pending}
          aria-busy={exactUndo.pending}
        >
          {exactUndo.pending ? "Undoing…" : "Exact undo"}
        </button>
      </div>
    </section>
  );
}
