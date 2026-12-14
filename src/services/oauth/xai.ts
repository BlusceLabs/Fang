/**
 * OAuth (PKCE) login for xAI / Grok subscriptions.
 *
 * xAI does not publish OAuth endpoints for its consumer subscriptions, so the
 * authorize/token URLs, client id, and scopes are configuration, not constants:
 *
 *   XAI_OAUTH_AUTHORIZE_URL  default https://accounts.x.ai/oauth2/authorize
 *   XAI_OAUTH_TOKEN_URL      default https://accounts.x.ai/oauth2/token
 *   XAI_OAUTH_CLIENT_ID      required for a real login
 *   XAI_OAUTH_SCOPES         default "openid profile email offline_access"
 *
 * Tokens land in secure storage (`xaiOauth`) and the access token is exposed
 * to the provider layer as the xAI key.
 */

import axios from 'axios'

import {
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
} from './crypto.js'
import { AuthCodeListener } from './auth-code-listener.js'
import { getSecureStorage } from '../../utils/secureStorage/index.js'
import { setStoredProviderApiKey } from '../../utils/providerCredentials.js'
import { openBrowser } from '../../utils/browser.js'
import { logForDebugging } from '../../utils/debug.js'

export interface XaiOAuthConfig {
  authorizeUrl: string
  tokenUrl: string
  clientId: string
  scopes: string
}

export function getXaiOAuthConfig(): XaiOAuthConfig {
  return {
    authorizeUrl:
      process.env.XAI_OAUTH_AUTHORIZE_URL ??
      'https://accounts.x.ai/oauth2/authorize',
    tokenUrl:
      process.env.XAI_OAUTH_TOKEN_URL ?? 'https://accounts.x.ai/oauth2/token',
    clientId: process.env.XAI_OAUTH_CLIENT_ID ?? '',
    scopes:
      process.env.XAI_OAUTH_SCOPES ?? 'openid profile email offline_access',
  }
}

export interface XaiOAuthTokens {
  accessToken: string
  refreshToken?: string
  /** Unix timestamp (ms) at which the access token expires. */
  expiresAt: number
  scopes: string[]
}

type StoredXaiOAuth = XaiOAuthTokens

function readStored(): StoredXaiOAuth | undefined {
  try {
    return getSecureStorage().read()?.xaiOauth as StoredXaiOAuth | undefined
  } catch {
    return undefined
  }
}

function storeTokens(tokens: StoredXaiOAuth): void {
  try {
    const storage = getSecureStorage()
    storage.update({ ...(storage.read() ?? {}), xaiOauth: tokens })
    // Expose the access token as the xAI provider key for this process.
    process.env.XAI_API_KEY = tokens.accessToken
    setStoredProviderApiKey('xai', tokens.accessToken)
  } catch (error) {
    logForDebugging(`[xai-oauth] failed to store tokens: ${String(error)}`)
  }
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
  scope?: string
}

function toTokens(data: TokenResponse, previous?: StoredXaiOAuth): XaiOAuthTokens {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? previous?.refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scopes: (data.scope ?? '').split(' ').filter(Boolean),
  }
}

/** Build the authorize URL for a PKCE login. */
export function buildXaiAuthUrl({
  codeChallenge,
  state,
  redirectUri,
  config = getXaiOAuthConfig(),
}: {
  codeChallenge: string
  state: string
  redirectUri: string
  config?: XaiOAuthConfig
}): string {
  const url = new URL(config.authorizeUrl)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', config.scopes)
  url.searchParams.set('code_challenge', codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  return url.toString()
}

async function exchangeCode({
  code,
  codeVerifier,
  redirectUri,
  config = getXaiOAuthConfig(),
}: {
  code: string
  codeVerifier: string
  redirectUri: string
  config?: XaiOAuthConfig
}): Promise<XaiOAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: config.clientId,
    code_verifier: codeVerifier,
  })
  const response = await axios.post<TokenResponse>(config.tokenUrl, body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 15000,
  })
  return toTokens(response.data)
}

/**
 * Run the interactive login: start the localhost callback server, open the
 * browser, wait for the redirect, exchange the code, and persist the tokens.
 *
 * Resolves with the tokens; rejects on timeout, state mismatch, or a token
 * error (e.g. wrong client id).
 */
export async function runXaiOAuthFlow({
  onUrl,
  signal,
}: {
  onUrl?: (url: string) => void
  signal?: AbortSignal
}): Promise<XaiOAuthTokens> {
  const config = getXaiOAuthConfig()
  if (!config.clientId) {
    throw new Error(
      'xAI OAuth needs a client id. Set XAI_OAUTH_CLIENT_ID (xAI does not publish one). For API-key access use the API option with XAI_API_KEY instead.',
    )
  }

  const listener = new AuthCodeListener('/callback')
  const port = await listener.start()
  const redirectUri = `http://localhost:${port}/callback`

  const codeVerifier = generateCodeVerifier()
  const codeChallenge = generateCodeChallenge(codeVerifier)
  const state = generateState()

  const authUrl = buildXaiAuthUrl({ codeChallenge, state, redirectUri, config })

  try {
    const code = await listener.waitForAuthorization(state, async () => {
      onUrl?.(authUrl)
      void openBrowser(authUrl)
    })
    if (signal?.aborted) throw new Error('xAI login aborted')
    const tokens = await exchangeCode({
      code,
      codeVerifier,
      redirectUri,
      config,
    })
    storeTokens(tokens)
    return tokens
  } finally {
    listener.close()
  }
}

/**
 * The stored access token, refreshed when expired and a refresh token is
 * available. Returns undefined when not logged in.
 */
export async function getValidXaiAccessToken(): Promise<string | undefined> {
  const stored = readStored()
  if (!stored) return undefined
  if (Date.now() < stored.expiresAt - 60_000 || !stored.refreshToken) {
    return stored.accessToken
  }

  const config = getXaiOAuthConfig()
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
    client_id: config.clientId,
  })
  try {
    const response = await axios.post<TokenResponse>(
      config.tokenUrl,
      body.toString(),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 15000,
      },
    )
    const tokens = toTokens(response.data, stored)
    storeTokens(tokens)
    return tokens.accessToken
  } catch (error) {
    logForDebugging(`[xai-oauth] refresh failed: ${String(error)}`)
    return stored.accessToken
  }
}
