/**
 * Process-wide hardening applied at startup.
 *
 * The entrypoint calls these before it spawns anything; each is idempotent and
 * returns whether it applied on this platform.
 */

/**
 * Stop Windows from resolving bare program names through the current
 * directory before PATH (git, rg, node, powershell).
 *
 * The agent's cwd is the repo it works in, which anyone who can commit to
 * that repo controls: a planted `git.exe` at its root would run as the user
 * on the next spawn. `NoDefaultCurrentDirectoryInExePath` is Microsoft's
 * documented switch (its value is irrelevant) and removes only the implicit
 * cwd lookup - explicit paths and PATH entries are unchanged. It is
 * deliberately inherited by children: cmd.exe, libuv/Node and Go read it too.
 *
 * Returns true only when it applied (Windows).
 */
export function disableCwdExecutableSearch(): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  process.env.NoDefaultCurrentDirectoryInExePath ??= '1'
  return true
}
