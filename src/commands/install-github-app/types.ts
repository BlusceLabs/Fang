/**
 * Shared types for the /install-github-app flow.
 */

/** GitHub Actions workflows that can be installed. */
export type Workflow = 'claude' | 'claude-review'

/** A non-fatal problem detected while checking the environment. */
export type Warning = {
  title: string
  message: string
  instructions: string[]
}

/** Step of the install wizard currently shown. */
export type InstallGitHubAppStep =
  | 'check-gh'
  | 'warnings'
  | 'choose-repo'
  | 'install-app'
  | 'select-workflows'
  | 'check-existing-workflow'
  | 'check-existing-secret'
  | 'api-key'
  | 'oauth-flow'
  | 'creating'
  | 'success'
  | 'error'

/** Wizard state for the /install-github-app flow. */
export type State = {
  step: InstallGitHubAppStep
  selectedRepoName: string
  currentRepo: string
  useCurrentRepo: boolean
  apiKeyOrOAuthToken: string
  useExistingKey: boolean
  currentWorkflowInstallStep: number
  warnings: Warning[]
  secretExists: boolean
  secretName: string
  useExistingSecret: boolean
  workflowExists: boolean
  selectedWorkflows: Workflow[]
  selectedApiKeyOption: 'existing' | 'new' | 'oauth'
  authType: 'api_key' | 'oauth_token'
  /** What to do about an existing workflow file. */
  workflowAction?: 'update' | 'skip' | 'exit'
  /** Error message shown on the error step. */
  error?: string
  /** Short reason for the error. */
  errorReason?: string
  /** Additional instructions shown with the error. */
  errorInstructions?: string[]
}
