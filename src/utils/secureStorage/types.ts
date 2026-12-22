/**
 * Types for the secure credential storage (OS keychain, falling back to a
 * plaintext file).
 */
import type { RateLimitTier, SubscriptionType } from '../../services/oauth/types.js'

/** Discovery state cached alongside an MCP OAuth token. */
export type McpOAuthDiscoveryState = {
  authorizationServerUrl?: string
  resourceMetadataUrl?: string
}

/** Cached OAuth credentials for one MCP server. */
export type McpOAuthTokenData = {
  serverName: string
  serverUrl: string
  accessToken: string
  /** Unix timestamp (ms) at which the access token expires. */
  expiresAt: number
  refreshToken?: string
  scope?: string
  clientId?: string
  clientSecret?: string
  /** Scope requested by a step-up authorization challenge. */
  stepUpScope?: string
  discoveryState?: McpOAuthDiscoveryState
}

/** Durable OAuth client registration for one MCP server. */
export type McpOAuthClientConfig = {
  clientId?: string
  clientSecret?: string
}

/** Fang.ai OAuth credentials kept in secure storage. */
export type FangAiOAuthData = {
  accessToken: string
  refreshToken?: string
  /** Unix timestamp (ms) at which the access token expires. */
  expiresAt: number
  scopes: string[]
  subscriptionType: SubscriptionType | null
  rateLimitTier: RateLimitTier | null
}

/** Everything persisted in secure storage. */
export type SecureStorageData = {
  mcpOAuth?: Record<string, McpOAuthTokenData>
  mcpOAuthClientConfig?: Record<string, McpOAuthClientConfig>
  pluginSecrets?: Record<string, Record<string, string>>
  trustedDeviceToken?: string
  fangAiOauth?: FangAiOAuthData
  /** Per-provider API keys saved by `/connect`, keyed by models.dev provider id. */
  fangApiKeys?: Record<string, string>
  fangWebSearchApiKeys?: Record<string, string>
  /** Cached XAA IdP id_tokens, keyed by normalized IdP issuer. */
  mcpXaaIdp?: Record<string, { idToken: string; expiresAt: number }>
  /** XAA IdP client secrets, keyed by normalized IdP issuer. */
  mcpXaaIdpConfig?: Record<string, { clientSecret: string }>
  [key: string]: unknown
}

/** Platform-specific secure storage implementation. */
export type SecureStorage = {
  /** Backend name, for diagnostics (e.g. "macos-keychain", "plaintext"). */
  name: string
  read(): SecureStorageData | null
  readAsync(): Promise<SecureStorageData | null>
  update(data: SecureStorageData): { success: boolean; warning?: string }
  delete(): boolean
}
