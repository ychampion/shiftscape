# Deployment

Shiftscape has one production topology: a Cloudflare Worker serves the React application and
the `/api/*` routes, while the `SiteRoom` SQLite Durable Object owns authoritative room state.
The same deployed origin is used by the superintendent and by a WebMCP-capable agent browser.

Do not publish a separate copy of the application on another hosting product. Without the
same Worker routes and Durable Object binding, that copy would create a second authority and
could not participate in the live room. ChatGPT's in-app browser should open the canonical
Cloudflare URL directly.

## Owner gates

Complete these checks in an owner-controlled session before the first external release:

1. Enable GitHub private vulnerability reporting and verify that an unaffiliated user can
   reach **Report a vulnerability**.
2. Choose the final hostname and create a hostname-bound Cloudflare Turnstile widget for it.
3. Confirm that rate-limit namespace IDs `1001` and `1002` are not shared by another Worker in
   the production account. Cloudflare rate-limit namespace IDs are account-wide.
4. Store three independent production values with Wrangler. `ROOM_HANDLE_SECRET` must contain
   at least 32 high-entropy characters and must not reuse either Turnstile value.

   ```bash
   pnpm exec wrangler secret put TURNSTILE_SITE_KEY
   pnpm exec wrangler secret put TURNSTILE_SECRET_KEY
   pnpm exec wrangler secret put ROOM_HANDLE_SECRET
   ```

5. Review `wrangler.jsonc`, the Cloudflare account name, bindings, compatibility date,
   observability settings, and source-map policy. Do not place account identifiers or secret
   values in the repository.
6. Run the complete local release gate:

   ```bash
   pnpm install --frozen-lockfile
   pnpm exec playwright install chromium
   pnpm verify:release
   ```

The gate runs lint, formatting, TypeScript, 134 source tests, 29 Worker tests, browser flows,
the production build, generated Cloudflare binding checks, a Wrangler dry run, and native
Chrome WebMCP registration and execution. Test counts can grow; the command's exit status is
authoritative.

## Release

Only the repository owner should perform the external write:

```bash
pnpm deploy
```

`pnpm deploy` repeats the full release gate before invoking `wrangler deploy --strict`.
Strict mode prevents an upload when the remote Worker changed independently. Record the
deployed version ID and URL in the private release log; do not commit credentials or private
account metadata.

## Production smoke check

Use a clean browser profile with no prior Shiftscape storage:

1. Open the deployed root URL and confirm the Turnstile-backed provisioning path creates a
   new signed Riverside room.
2. Confirm the page reports the live Durable Object connection and all 11 WebMCP tools.
3. Select a site object or ground region, then open the bounded agent companion through
   **Open with agent** in a WebMCP-enabled Chrome or ChatGPT's in-app browser.
4. Read the current site, inspect the movement graph, compose and rehearse a proposal, and
   verify that each tool visibly focuses or changes both connected pages.
5. Answer a field question as the superintendent. Confirm the world revision advances, the
   old proposal is rejected as stale without an audit mutation, and the agent must reread and
   replan.
6. Confirm that the agent cannot answer field truth, edit the physical world, approve a plan,
   reset the room, dispatch actors, or access superintendent controls.
7. Approve the recovered rehearsal in the human page, open the shift briefing, perform exact
   undo, and confirm the approval is removed by a compensating revision rather than history
   deletion.
8. Review Cloudflare logs for provisioning failures, unexpected 5xx responses, leaked
   capability material, or repeated rate-limit rejection. Use synthetic data only.

The local native verifier cannot bypass production Turnstile and is not a substitute for this
manual post-deployment check.

## Rollback

List recent Worker versions and roll back to a known version when an application regression
is found:

```bash
pnpm exec wrangler versions list
pnpm exec wrangler rollback <version-id> --message "Rollback after release verification"
```

A Worker rollback does not reverse Durable Object schema migrations or delete room data.
Inspect migration compatibility before rolling back a version that changed persisted state.
Shiftscape currently has only the initial `v1` SQLite Durable Object migration, but this rule
must remain part of future release review.
