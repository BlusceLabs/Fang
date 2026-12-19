# web/ - the local dashboard (`fang dashboard`)

Applies on top of the root `AGENTS.md`. The dashboard is a Bun-served React app
over Fang's session metadata: `web/server.ts` is the HTTP API,
`web/App.tsx` the views, `web/client.tsx` the browser entry,
`web/index.html` + `web/style.css` the shell, `src/cli/dashboard.ts` the
command, and `scripts/check-dashboard.ts` its check.

## The dashboard complements the CLI - it is not a second chat surface

- Do **not** re-implement the transcript, the composer or the agent loop in
  `web/`. The chat view drives the real CLI headless instead: one
  `fang -p <prompt> --output-format stream-json` child per turn, resumed with
  `--resume <session>` from the result event, with the server relaying the
  events and the page only displaying them. The CLI child owns every write to
  the session. Anything added to the Ink TUI should show up there
  automatically.
- Inspector-style UI is fine: session lists, stats, status panels, detail views.
  Keep their state independent of any running session, and make their failures
  non-destructive so the rest of the page keeps working.

## Rules

- **One authorization model.** On loopback, that model is OS-level access:
  bind loopback by default and validate the `Host` header (DNS rebinding).
  A non-loopback bind requires the explicit `--insecure` flag and a warning;
  if authentication is ever added for that case, it is ONE scheme for every
  route and WebSocket endpoint - never a second one beside it.
- **Writes go through the CLI's own layers, never a parallel config path.**
  The Model view updates the route with `setTokenEnvOverrides` (the same
  layer as `/model`), and chat turns run the real CLI child. The dashboard
  never writes session transcripts, and secret VALUES never cross into it:
  reads expose names and scopes only, and no route accepts a credential.
- **Split by surface, not by growth.** `web/server.ts` holds the API today; a
  new surface gets its own module rather than a longer switch.
- **Checks are the tests.** Extend `scripts/check-dashboard.ts` (sandboxed
  `FANG_CONFIG_DIR`, seeded transcripts, real HTTP requests) with any new route
  or behavior. Do not write to the real `~/.fang`.
- The frontend is React, bundled by Bun from `index.html` (no Vite or separate
  build step). A new dependency needs a reason; the UI stays a thin reader of
  the JSON API.
