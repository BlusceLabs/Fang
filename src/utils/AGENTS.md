# src/utils/ - shared helpers

Applies on top of the root `AGENTS.md`. These rules govern **new** helpers and
modules; older files predate them and stay until touched, like every existing
flat sibling in this tree.

## Before adding a helper: three tests, all must pass

1. **Callers.** Two or more distinct areas under `src/` import it today - name
   them in the change description. A helper with one calling area stays in
   that area. "It will be reused" is not a caller.
2. **Subject.** It fits an existing module, or it starts a module named for a
   subject a newcomer would guess (`ssrf.ts`, `subtreeIdle.ts`) with enough
   code to be worth a file. Refused names: `misc`, `common`, `helpers`,
   `shared`, `base`, `core`, `compat`.
3. **Product.** A new leaf helper reads no settings, no secret and no Fang
   home, and its names mention no session, agent, tool, plugin or dashboard.
   The caller passes in the path, the value or the timeout.

Search here first: private copies of `stripAnsi`, `isWithin`, `atomicJsonWrite`
and loopback checks were written elsewhere while a shared one existed or now
exists.

## Imports

Keep a leaf helper's imports downward: the standard library, third-party
packages, and other `utils` modules. A helper that needs `src/tools/`,
`src/services/`, `src/bootstrap/` or `src/screens/` is not a leaf - it belongs
to that area (or takes the value as a parameter).

Two documented exceptions exist in this tree because the dependency is
deliberate and the cycle would be worse:

- `runtimeScope.ts`: the context stack other areas bind into; it imports
  nothing from them.
- `logRedaction.ts`: the hook the secrets service registers into, so log
  writers never import secrets.

An exception carries a comment on the line above explaining why.

## Shape

- One subject per module. Functions and small types: no registry, no
  singleton, no background thread, no work at import time, no module-level
  mutable state.
- New callers import from the module directly
  (`import { isWithin } from './path.js'`), not from a barrel.
- A helper leaves when it gains an owner. When it starts to need product
  knowledge, move it to the area that owns that knowledge; never add a
  profile or settings parameter to keep it here.

## Checks

This checkout has no test framework: every helper's behavior is covered by a
`scripts/check-*.ts` script (discovered automatically by `bun run check`),
which exercises the exported functions with fixtures and sandboxed state.
