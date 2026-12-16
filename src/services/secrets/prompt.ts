import { listSecretSummaries } from './index.js'

const MAX_LISTED_SECRETS = 50

/**
 * System-prompt section listing configured secret names (never values), so
 * the model knows which environment variables are already available.
 */
export function getSecretsPromptSection(): string | null {
  const secrets = listSecretSummaries().slice(0, MAX_LISTED_SECRETS)
  if (secrets.length === 0) return null
  return [
    '<env-secrets>',
    'These environment secrets are configured and injected into child-process environments (shell commands, MCP servers, LSP servers). Their values are hidden from you and are best-effort redacted from tool output:',
    ...secrets.map(secret => `  - ${secret.name} (${secret.scope})`),
    'When a task needs a secret that is not listed, call RequestSecret. Never ask the user to paste a secret into chat. The user can also manage secrets themselves with the /secret command.',
    '</env-secrets>',
  ].join('\n')
}
