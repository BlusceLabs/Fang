# Fang Security Policy

This document describes Fang's trust model, names the one security boundary
the project treats as load-bearing, and defines the scope for vulnerability
reports. It covers the CLI source in this repository.

## 1. Reporting a Vulnerability

Report privately via
[GitHub Security Advisories](https://github.com/BlusceLabs/Fang/security/advisories/new).
Do not open public issues for security vulnerabilities. **Fang does not
operate a bug bounty program.**

A useful report includes:

- A concise description and severity assessment.
- The affected component, by file path and line range
  (e.g. `src/tools/BashTool/bashSecurity.ts:120-145`).
- Environment details (`fang --version`, commit SHA, OS, Bun version).
- A reproduction against `main` or the latest release.
- A statement of which trust boundary in §2 is crossed.

Please read §2 and §3 before submitting. Reports that demonstrate limits of an
in-process heuristic this policy does not treat as a boundary are closed as
out of scope under §3 - they are still welcome as regular issues.

## 2. Trust Model

Fang is a single-tenant personal agent. Its posture is layered, and the layers
are not equally load-bearing.

### 2.1 Definitions

- **Agent process.** The Bun process running Fang, including every module it
  has loaded (skills, plugins, hook handlers, MCP servers it spawns).
- **Input surface.** Any channel through which content enters the agent's
  context: operator input, web fetches, file reads, MCP server responses, tool
  results, hook output.
- **Trust envelope.** The resources the operator has implicitly granted Fang
  access to by running it - typically whatever their own user account can
  reach on the host.
- **Stance.** An explicit statement in Fang's documentation or code about how
  a consuming layer should treat agent output (e.g. "the dashboard renders
  agent output as inert HTML").

### 2.2 The Boundary: OS-Level Isolation

**The only security boundary against an adversarial LLM is the operating
system.** Nothing inside the agent process is containment - not the approval
gate, not secret redaction, not a permission rule, not a read-only command
validator. Any in-process component that screens model output is a heuristic
operating on an attacker-influenced string, and this policy treats it as such.

Fang is a developer tool: by default it runs with the operator's privileges,
and that is the supported posture for content the operator controls. Where
sandboxing is enabled (the sandbox settings, `src/utils/sandbox/`), it is the
OS-level boundary for the commands it wraps. Operators who ingest content they
do not control - the open web, untrusted repositories, third-party MCP
servers - should run Fang inside a container or VM whose filesystem, network
and process policy they chose. A sandbox that only wraps some code paths does
not contain the rest of the agent process.

### 2.3 Credential Scoping

Fang filters the environment it passes to subprocesses (`subprocessEnv()`):
host credentials are stripped for child processes unless explicitly declared
by the operator or a loaded skill. The secret store and its redaction
(`src/services/secrets/`) keep values out of tool results and the transcript.

This reduces casual exfiltration. It is not containment: anything running
inside the agent process can read what the agent itself can read, including
in-memory credentials. The mitigation against a compromised in-process
component is operator review before install.

### 2.4 In-Process Heuristics

These components screen or warn about model behavior. They are useful, and
they are not boundaries:

- **The permission system and approval prompts** (`src/utils/permissions/`)
  decide whether a tool call may run. They catch cooperative-mode mistakes,
  not adversarial output.
- **Static command validators** for Bash and PowerShell
  (`src/tools/BashTool/bashSecurity.ts`,
  `src/tools/PowerShellTool/powershellSecurity.ts`,
  `src/utils/bash/...`) parse and classify commands. Shell is Turing-complete;
  a classifier over command strings is structurally incomplete.
- **Secret redaction** strips stored secret values from output. A motivated
  producer will defeat it.
- **Read-only command validation** decides which commands may run without a
  prompt.

### 2.5 Plugin, Skill and Hook Trust Model

Plugins, skills and hook handlers load into the agent process and run with
full agent privileges: they can read the same credentials, call the same
tools and import the same modules as anything shipped in-tree. The boundary
for third-party extensions is operator review before install. A malicious or
buggy plugin is not a vulnerability in Fang itself; bugs in Fang's install or
discovery path that prevent an operator from seeing what they are installing
are in scope under §3.1.

### 2.6 External Surfaces

An external surface is any channel outside the local agent process through
which a caller can dispatch agent work or receive agent output. In this
repository: the Remote Control bridge and session ingress (`src/bridge/`,
`src/utils/sessionIngressAuth.ts`), the API server (`src/server/`), the UDS
inbox (`src/utils/udsMessaging.ts`), MCP servers, and hook commands.

Uniform rules:

1. **Authorization is required at every surface that crosses a trust
   boundary.** For network surfaces that means an operator-configured
   credential or allowlist; for local-IPC surfaces it means OS-level access
   control (file permissions, loopback-only binds).
2. **Session identifiers are routing handles, not authorization
   boundaries.** Knowing another caller's session ID does not grant access;
   authorization is re-checked.
3. **Profiles are not tenants.** Every profile home under one OS user is
   inside the same trust envelope. Isolating users from each other requires
   separate OS users or containers.
4. **Binding a local-only surface to a non-loopback interface is a
   break-glass operator decision**, and public-exposure hardening becomes the
   operator's responsibility.

## 3. Scope

### 3.1 In Scope

- Escape from a declared OS-level isolation posture: an attacker-controlled
  code path reaching state the posture claimed to confine.
- Unauthorized external-surface access: a caller outside the configured
  authorization set dispatching work or receiving output.
- Credential exfiltration: operator credentials or session authorization
  material reaching a destination outside the trust envelope through a
  mechanism that should have prevented it.
- Trust-model documentation violations: code behaving contrary to this
  policy or to a documented stance about how a consuming layer renders agent
  output.

### 3.2 Out of Scope

"Out of scope" means "not a security vulnerability under this policy", not
"not worth reporting". Hardening ideas are welcome as regular issues.

- **Bypasses of in-process heuristics** - approval-gate, validator or
  redaction bypasses. These components are not boundaries.
- **Prompt injection per se.** Getting the model to emit unusual output is
  not itself a vulnerability; without a chained §3.1 outcome there is nothing
  to act on.
- **Consequences of a chosen isolation posture** - a code path doing what the
  posture permits. This includes reports requiring pre-existing write access
  to operator-owned configuration or credential files.
- **LLM provider data handling** - content sent to the configured model
  provider is governed by that provider's policies, not by Fang.
- **External MCP server behavior** - MCP servers you configure are outside
  Fang's trust boundary, as described in §2.5; their bugs and data handling
  are the operator's review surface.
- **Sibling-profile reach** between profiles under one OS user.
- **Documented break-glass settings** - `--insecure`-style flags, disabled
  approvals, bypass-permissions mode (`src/utils/permissions/bypassPermissionsKillswitch.ts`),
  and similar operator-selected trade-offs.
- **Community skills and plugins** - the operator's review surface, not
  Fang's trust surface.
- **Public exposure without external controls** - internet-facing gateway or
  API without authentication, VPN or firewall.
- **Tool-level read/write restrictions where shell is permitted** - if a path
  is reachable via the terminal tool, reports that another file tool reaches
  it add nothing.

## 4. Deployment Hardening

- Run Fang as a non-root user.
- Keep API keys in the secret store or environment files with tight
  permissions, never in version control.
- Do not expose the gateway or API server to the public internet without a
  VPN, Tailscale or firewall.
- Configure credentials or an allowlist for every network-exposed surface you
  enable.
- Review third-party plugins, skills and hooks before install - read their
  code, not just their description.
- Prefer a container or VM for work on untrusted repositories.

## 5. Disclosure

- **Window:** 90 days from report, or until a fix is released, whichever comes
  first.
- **Channel:** the GitHub Security Advisory thread.
- **Credit:** reporters are credited in release notes unless anonymity is
  requested.
