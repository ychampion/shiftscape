import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import type {
  BriefingDrawerModel,
  GuideStripModel,
  InspectorDrawerModel,
  ProductTone,
  ToolCallStatus,
} from "./types";

function toolStatusTone(status: ToolCallStatus): ProductTone {
  switch (status) {
    case "running":
      return "info";
    case "succeeded":
      return "positive";
    case "rejected":
      return "warning";
    case "failed":
      return "critical";
  }
}

function DrawerSurface({
  open,
  title,
  eyebrow,
  onClose,
  children,
  className,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly eyebrow: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly className: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className={`ss-drawer ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <header className="ss-drawer__header">
        <div>
          <span className="ss-kicker">{eyebrow}</span>
          <h2 id={titleId}>{title}</h2>
        </div>
        <button
          type="button"
          className="ss-icon-button"
          onClick={onClose}
          aria-label={`Close ${title}`}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div className="ss-drawer__body">{children}</div>
    </dialog>
  );
}

export function BriefingDrawer({ model }: { readonly model: BriefingDrawerModel }) {
  const briefing = model.briefing;

  return (
    <DrawerSurface
      open={model.open}
      title={briefing.title}
      eyebrow="Approved shift briefing"
      onClose={model.onClose}
      className="ss-briefing-drawer"
    >
      <div className="ss-briefing-lead">
        <span>{briefing.shiftWindowLabel}</span>
        <strong>{briefing.objective}</strong>
      </div>

      <section aria-labelledby="ss-briefing-arrivals">
        <h3 id="ss-briefing-arrivals">Arrival sequence</h3>
        <ol>
          {briefing.arrivalSequence.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="ss-briefing-controls">
        <h3 id="ss-briefing-controls">Controls to hold</h3>
        <ul>
          {briefing.siteControls.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="ss-briefing-stop" aria-labelledby="ss-briefing-stop">
        <h3 id="ss-briefing-stop">Stop-work triggers</h3>
        <ul>
          {briefing.stopWorkTriggers.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <footer className="ss-briefing-footer">
        <div>
          <strong>{briefing.approvalLabel}</strong>
          <span>{briefing.revisionLabel}</span>
        </div>
        <button
          type="button"
          className="ss-button ss-button--primary"
          onClick={() => void model.onCopyBriefing()}
        >
          Copy briefing
        </button>
      </footer>
    </DrawerSurface>
  );
}

export function InspectorDrawer({ model }: { readonly model: InspectorDrawerModel }) {
  return (
    <DrawerSurface
      open={model.open}
      title="Tool & audit inspector"
      eyebrow="Technical evidence"
      onClose={model.onClose}
      className="ss-inspector-drawer"
    >
      <section className="ss-inspector-section" aria-labelledby="ss-registered-tools">
        <h3 id="ss-registered-tools">Registered WebMCP tools</h3>
        <div className="ss-tool-chips">
          {model.registeredToolNames.length > 0 ? (
            model.registeredToolNames.map((toolName) => <code key={toolName}>{toolName}</code>)
          ) : (
            <p>No tools are registered in this browser.</p>
          )}
        </div>
      </section>

      <section className="ss-inspector-section" aria-labelledby="ss-tool-calls">
        <h3 id="ss-tool-calls">Visible tool activity</h3>
        <div className="ss-tool-call-list">
          {model.toolCalls.length > 0 ? (
            model.toolCalls.map((call) => (
              <details className="ss-tool-call" key={call.id}>
                <summary>
                  <span
                    className="ss-status-dot"
                    data-tone={toolStatusTone(call.status)}
                    aria-hidden="true"
                  />
                  <span>
                    <code>{call.toolName}</code>
                    <small>
                      {call.timestampLabel} · {call.revisionLabel}
                    </small>
                  </span>
                  <strong data-tone={toolStatusTone(call.status)}>{call.statusLabel}</strong>
                </summary>
                <div className="ss-tool-call__detail">
                  <p>{call.summary}</p>
                  {call.affectedObjectLabels.length > 0 ? (
                    <p>
                      <strong>Affected:</strong> {call.affectedObjectLabels.join(", ")}
                    </p>
                  ) : null}
                  <div className="ss-tool-payloads">
                    <div>
                      <span>Input</span>
                      <pre>{call.inputPreview}</pre>
                    </div>
                    <div>
                      <span>Output</span>
                      <pre>{call.outputPreview}</pre>
                    </div>
                  </div>
                </div>
              </details>
            ))
          ) : (
            <p>No WebMCP calls have been recorded in this room.</p>
          )}
        </div>
      </section>

      {model.hazardEvidence ? (
        <section className="ss-inspector-section" aria-labelledby="ss-hazard-evidence">
          <h3 id="ss-hazard-evidence">Selected hazard evidence</h3>
          <div className="ss-hazard-evidence">
            <strong>{model.hazardEvidence.label}</strong>
            <p>{model.hazardEvidence.summary}</p>
            <code>{model.hazardEvidence.episodeId}</code>
            <ol>
              {model.hazardEvidence.rawEvents.map((event) => (
                <li key={event.id}>
                  <div>
                    <strong>{event.kindLabel}</strong>
                    <span data-severity={event.severity}>{event.severity}</span>
                  </div>
                  <small>
                    {event.timeLabel} · {event.durationLabel}
                    {event.clearanceLabel ? ` · ${event.clearanceLabel}` : ""}
                  </small>
                  <p>{event.message}</p>
                  <code>{event.id}</code>
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}

      <section className="ss-inspector-section" aria-labelledby="ss-audit-history">
        <h3 id="ss-audit-history">Room audit history</h3>
        <ol className="ss-audit-list">
          {model.auditRecords.map((record) => (
            <li key={record.id}>
              <span className="ss-audit-list__rail" aria-hidden="true" />
              <div>
                <strong>{record.actionLabel}</strong>
                <span>{record.actorLabel}</span>
                <small>
                  {record.timestampLabel} · {record.revisionLabel}
                </small>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <details className="ss-fingerprint">
        <summary>Revision fingerprint</summary>
        <dl>
          {model.fingerprintFields.map((field) => (
            <div key={field.label}>
              <dt>{field.label}</dt>
              <dd>
                <code>{field.value}</code>
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </DrawerSurface>
  );
}

export function GuideStrip({
  model,
  onNavigate,
}: {
  readonly model: GuideStripModel;
  readonly onNavigate?: (controlId: string) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const currentStepId = model.steps.find((step) => step.state === "current")?.id;

  useEffect(() => {
    if (!model.visible || !currentStepId) return;
    const list = listRef.current;
    const currentStep = list?.querySelector<HTMLElement>(`[data-guide-step="${currentStepId}"]`);
    if (!list || !currentStep || typeof list.scrollTo !== "function") return;
    list.scrollTo({ left: currentStep.offsetLeft - list.offsetLeft, behavior: "auto" });
  }, [currentStepId, model.visible]);

  if (!model.visible) return null;

  return (
    <aside className="ss-guide-strip" aria-label="Workspace guide">
      <div className="ss-guide-strip__heading">
        <span className="ss-kicker">Guide</span>
        <button
          type="button"
          className="ss-icon-button"
          onClick={model.onDismiss}
          aria-label="Dismiss guide"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <ol ref={listRef}>
        {model.steps.map((step, index) => (
          <li key={step.id} data-guide-step={step.id} data-state={step.state}>
            <a
              href={`#${step.controlId}`}
              aria-current={step.state === "current" ? "step" : undefined}
              onClick={(event) => {
                if (!onNavigate) return;
                event.preventDefault();
                onNavigate(step.controlId);
              }}
            >
              <span>{step.state === "complete" ? "✓" : index + 1}</span>
              <span>
                <strong>{step.label}</strong>
                <small>{step.detail}</small>
              </span>
            </a>
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function ProductLiveRegion({ message }: { readonly message: string }) {
  return (
    <div className="ss-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
