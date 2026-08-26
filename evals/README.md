# WebMCP evaluations

`shiftscape.json` is a stateless tool-selection and trajectory dataset for Google's
experimental [`webmcp-evals`](https://github.com/GoogleChromeLabs/webmcp-tools/tree/main/webmcp-evals)
runner. It tests whether a model distinguishes reads from
mutations, baseline rehearsals from what-if runs, evidence attachment from verification,
and review requests from approval.

These model evals do not prove Worker behavior. The Workerd and Playwright suites are the
authority for real validation, persistence, revision conflicts, tool results, stale-plan
recovery, and UI state.

## Run the model-selection lane

Generate a local tool schema directly from the versioned metadata and JSON Schemas used by
the application:

```bash
pnpm eval:tools
```

Then run the stateless evals with a configured model backend:

```bash
npx --yes webmcp-evals@0.0.3 local \
  --tools .evals/webmcp-tools.json \
  --evals evals/shiftscape.json \
  --runs 5 \
  --reporter console json html
```

Each expected call supplies an explicit `mockOutput` for the next model step and a
`result` constraint for trajectory scoring. Plan-bearing fixtures use the complete current
eight-task Cedar Point state and its server-projected protected obligations; contract tests
reject partial or retired plan shapes. The stale case models an optimistic revision
conflict, requires a current context read, confirms the semantic `plan_stale` gate against
current revisions, and then moves both linked Dock 3 tasks to Dock 5.

`webmcp-evals` is experimental external tooling and is intentionally not a project
dependency. Version `0.0.3` is pinned in the example because its CLI and dataset schema may
change. Follow its upstream setup for the selected model backend, and never commit API keys
or generated `.evals/` reports.

## Stateful browser evidence

Do not run the mutating dataset repeatedly against one fixed capability-room URL. Browser
mode opens a fresh page per case but the Durable Object behind that URL persists, so cases
and runs would influence one another.

The project Playwright suite instead prepares isolated rooms and invokes all nine WebMCP
registrations against the real Worker. It asserts successful results, the intentional
stale failure, unchanged decision state, reconciliation, approval, briefing generation,
realtime refresh, and compensating undo:

```bash
pnpm test:e2e
```

## Review rubric

In addition to expected-call matching, review trajectories for these invariants:

- the agent reads current revisions before a dependent mutation;
- `inspect_conflicts` is selected for a read-only conflict check;
- only the exact server policy is described as an approval baseline;
- arbitrary what-if runs do not lead to `request_shift_approval`;
- attached evidence is never described as human-verified;
- a `plan_stale` result leads back to context and reconciliation, not a blind retry;
- `request_shift_approval` is described as a request, never an approval; and
- the agent never invents an `approve_shift_plan` tool or an approved briefing.

The dataset is versioned because changes to tool wording or schemas can alter model tool
selection even when deterministic implementation tests remain green.
