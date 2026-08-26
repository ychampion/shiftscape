# Contributing to Shiftscape

Shiftscape is building a safer way for people and browser agents to rehearse operational
changes together. Contributions should preserve the project's central guarantee: a plan
cannot be approved against conditions that have changed underneath it.

## Before opening a change

1. Open an issue for substantial product or architecture changes so the scope and trust
   boundary are clear.
2. Keep examples and tests synthetic. Do not add personal, workforce, or production
   operational data.
3. Prefer a focused change that can be reviewed and reverted independently.

## Local development

Requirements:

- Node.js 22.12 or newer;
- pnpm 11.23.0, managed through Corepack; and
- a current Chrome build for manual WebMCP testing.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Before opening a pull request, run the same verification used by CI:

```bash
pnpm check
```

Browser-level checks can be run separately with `pnpm test:e2e` after installing the
Playwright browser declared by the project.

```bash
pnpm exec playwright install chromium
pnpm test:e2e
```

## Product and security expectations

- UI actions and WebMCP tools must call the same validated domain boundary.
- New mutations require explicit revision preconditions and idempotency coverage.
- Stale failures must prove that engine state and audit activity remain unchanged; the
  failed operation record retained for idempotent replay is expected.
- The WebMCP surface may request review but must not expose approval or evidence
  verification tools. Operator routes are a capability/UI boundary, not proof of identity.
- Server-owned required assumptions, checkpoints, protected operation labels, baseline
  minimum durations and quantities, dependency closure, and capability floors must not
  become agent-editable plan content.
- Only the persisted server-defined baseline rehearsal may unlock review or approval;
  caller-defined what-if runs must remain non-authorizing.
- Agent undo may compensate only its named latest eligible draft. Operator undo creates a
  compensating revision; neither path rewrites history.
- User-authored content remains plain data and must not be interpolated into tool
  metadata or rendered as HTML.

Read [the architecture](docs/architecture.md), [security model](docs/security-model.md),
and [WebMCP contract](docs/webmcp.md) before changing these surfaces.

## Commit and pull request quality

Explain why the change exists, include verification evidence, and call out anything that
was not tested. Pull requests should avoid unrelated formatting or dependency churn.

By contributing, you agree that your contribution is licensed under the project's
[Apache License 2.0](LICENSE).
