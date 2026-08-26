# WebMCP contract

Shiftscape uses the imperative `document.modelContext` API as a progressive enhancement.
WebMCP is currently a Community Group draft, so the application feature-detects support and
keeps the complete human workflow available when the API is absent.

The adapter contains no business logic. Each tool calls the same validated command/query
path used by the UI.

## Tool surface

| Tool                     | Effect                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `read_shift_context`     | Read the compact current world, plan head, assumptions, gates, and optional delta since a known world revision. |
| `propose_shift_plan`     | Create a draft against an explicit world revision; never approve or actuate it.                                 |
| `revise_shift_plan`      | Create a child plan revision from strict structured changes and explicit current revision preconditions.        |
| `inspect_conflicts`      | Run deterministic conflict checks against exact world and plan revisions.                                       |
| `run_shift_simulation`   | Record a deterministic rehearsal artifact for an exact fingerprint and bounded scenario/seed.                   |
| `attach_shift_evidence`  | Attach bounded evidence to an assumption; the evidence remains pending human verification.                      |
| `undo_last_plan_change`  | Compensate the named latest reversible change by creating a new revision.                                       |
| `request_shift_approval` | Recompute gates and open exact human review; it cannot approve.                                                 |
| `read_approved_briefing` | Return the briefing only while its approved fingerprint remains current.                                        |

There is deliberately no agent-callable `approve_shift_plan` tool.

## Revision preconditions

Every mutation carries the expected world revision. Plan mutations also carry the expected
plan revision. Mismatches return compact structured failures and perform no write:

```json
{
  "ok": false,
  "code": "STALE_WORLD_REVISION",
  "expected_world_revision": 7,
  "current_world_revision": 8,
  "changed_paths": ["/zones/dock-3/status"],
  "recovery": "read_shift_context"
}
```

Successful mutations return an operation ID, previous/current revisions, a change ID, and
a concise effect summary. Retries use the operation ID for idempotency.

## Registration lifecycle

- Register tools only while a shift workspace is active.
- Own registrations with an `AbortController` and abort them on unmount or route change.
- Honor the execution `AbortSignal` for API and rehearsal work.
- Keep names, titles, descriptions, schemas, and annotations static.
- Use strict JSON Schema Draft 2020-12 inputs with bounded text/arrays and
  `additionalProperties: false`.
- Validate every input again at the application and server boundaries.
- Set `readOnlyHint` only for genuinely read-only tools.
- Set `untrustedContentHint` on results containing operator-authored content.
- Return typed domain failures rather than throwing for expected conditions such as stale
  revisions or blocked approval gates.

## Testing

Contract tests verify tool discovery, schemas, annotations, registration cleanup, exact
side effects, cancellation, stale zero-write behavior, and unsupported-browser fallback.
Browser testing targets a pinned Chrome/WebMCP environment because the draft and browser
implementation can change independently.

Primary references:

- [WebMCP specification](https://webmachinelearning.github.io/webmcp/)
- [Chrome imperative API guide](https://developer.chrome.com/docs/ai/webmcp/imperative-api)
- [Secure WebMCP tools](https://developer.chrome.com/docs/ai/webmcp/secure-tools)
- [WebMCP evals](https://developer.chrome.com/docs/ai/webmcp/evals)
