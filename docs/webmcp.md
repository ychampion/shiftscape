# WebMCP contract

Shiftscape uses the imperative `document.modelContext` API as a progressive enhancement.
WebMCP is currently a Community Group draft, so the application feature-detects support
and keeps the complete human workflow available when the API is absent.

The adapter contains no business logic. Each tool calls the same validated room API used
by the UI.

## Tool surface

| Tool                     | Effect                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `read_shift_context`     | Read the compact current world, plan head, assumptions, and gates; return `world_unchanged` when the supplied revision is current.  |
| `propose_shift_plan`     | Create a draft against explicit revisions; never approve or actuate it.                                                             |
| `revise_shift_plan`      | Create a child plan revision from strict structured changes and exact revision preconditions.                                       |
| `inspect_conflicts`      | Run deterministic conflict checks against exact world and plan revisions.                                                           |
| `run_shift_simulation`   | Record a deterministic rehearsal for an exact fingerprint and bounded scenario/seed. Only the room baseline can authorize approval. |
| `attach_shift_evidence`  | Attach bounded evidence to an assumption; it remains pending operator verification.                                                 |
| `undo_last_plan_change`  | Compensate the named latest reversible change by creating a new revision.                                                           |
| `request_shift_approval` | Recompute gates and open exact operator review; it cannot approve.                                                                  |
| `read_approved_briefing` | Return the briefing only while its approved fingerprint remains current.                                                            |

There is deliberately no agent-callable `approve_shift_plan` or assumption-verification
tool.

## Revision preconditions

Every mutation carries the expected world and plan revisions. Mismatches return compact
structured failures without changing world, plan, rehearsal, approval, or activity state.
The failure response is retained for idempotent replay. For example, a caller that submits
an old world revision receives:

```json
{
  "ok": false,
  "operation_id": "agent-request-7",
  "error": {
    "code": "revision_conflict",
    "resource": "world",
    "expected": 1,
    "actual": 2
  },
  "context": {
    "world_revision": 2,
    "plan_revision": 4,
    "plan_world_revision": 1,
    "assessment_status": "stale"
  }
}
```

If the caller supplies current revisions but the plan itself was built against an older
world, the domain failure is `plan_stale`. Both failures leave decision state and audit
activity unchanged. Successful mutations return their operation ID, typed result, and
refreshed room context. Exact retries return the stored response; a reused operation ID
with another payload is rejected.

## Rehearsal authority

`run_shift_simulation` accepts a bounded scenario and seed so agents can explore useful
what-if conditions. The result records its exact revisions, scenario, seed, actor, policy
version, metrics, trace, blockers, SHA-256 result digest, and whether it is eligible as the
approval baseline.

`baseline_eligible` means that a run exactly matches the room's server-defined scenario and
seed. It must also pass with no blockers before it can satisfy `request_shift_approval` or
the operator approval gate. Arbitrary or adversarial what-if runs remain ineligible.

## Registration lifecycle

- Register tools only while a shift workspace and capability room are active.
- Own registrations with an `AbortController` and abort them on unmount or room change.
- Combine the registration lifecycle signal with each execution `AbortSignal` for API work.
- Keep names, titles, descriptions, schemas, and annotations static.
- Use strict JSON Schema Draft 2020-12 inputs with bounded text/arrays and
  `additionalProperties: false`.
- Validate every input at the Worker route and domain boundaries; adapter casts are not a
  security boundary.
- Derive actor identity and occurrence time at the server boundary; caller-supplied actor
  or timestamp properties are rejected as unknown input.
- Set `readOnlyHint` only for genuinely read-only tools.
- Set `untrustedContentHint` on results containing operator-authored content.
- Accept evidence source links only over HTTPS and never fetch those links on behalf of
  the agent.
- Return typed domain failures rather than throwing for expected conditions such as stale
  revisions or blocked approval gates.

WebMCP annotations are advisory. None of these hints replace server validation, exact
revision checks, baseline-policy enforcement, or the absence of an approval tool.

## Testing

Unit contract tests verify tool discovery, schemas, annotations, registration cleanup,
exact side effects, execution and lifecycle cancellation, stale decision-state behavior,
and unsupported-browser fallback. Workerd tests exercise the real Worker, SQLite Durable
Object, idempotent replay, authority derivation, room isolation, baseline-gated approval,
WebSocket broadcasts, and briefing generation.

Browser automation uses a pre-registration `document.modelContext` harness for
deterministic tool discovery and execution checks. A compatible Chrome/WebMCP build is
still required for final manual testing because the draft and browser implementation can
change independently.

Primary references:

- [WebMCP specification](https://webmachinelearning.github.io/webmcp/)
- [Chrome imperative API guide](https://developer.chrome.com/docs/ai/webmcp/imperative-api)
- [Secure WebMCP tools](https://developer.chrome.com/docs/ai/webmcp/secure-tools)
- [WebMCP evals](https://developer.chrome.com/docs/ai/webmcp/evals)
