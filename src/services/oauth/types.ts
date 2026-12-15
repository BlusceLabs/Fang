/**
 * Types for the Claude.ai OAuth flow, token storage and referral (guest
 * passes) API.
 */

/** Subscription plan of a Claude.ai account. */
export type SubscriptionType = 'pro' | 'max' | 'team' | 'enterprise'

/**
 * Rate-limit tier reported by the profile endpoint. Known values are listed
 * for autocomplete; the backend may introduce new ones.
 */
export type RateLimitTier =
  | 'default_claude_max_5x'
  | 'default_claude_max_20x'
  | (string & {})

/** How the subscription is billed. */
export type BillingType =
  | 'stripe_subscription'
  | 'stripe_subscription_contracted'
  | 'apple_subscription'
  | 'google_play_subscription'

/** App-level OAuth token bundle stored in secure storage. */
export type OAuthTokens = {
  accessToken: string
  refreshToken?: string | null
  /** Unix timestamp (ms) at which the access token expires; null when unknown. */
  expiresAt: number | null
  scopes: string[]
  subscriptionType: SubscriptionType | null
  rateLimitTier: RateLimitTier | null
  profile?: OAuthProfileResponse
  tokenAccount?: {
    uuid: string
    emailAddress?: string
    organizationUuid?: string
  }
}

/** Raw token endpoint response from the OAuth server. */
export type OAuthTokenExchangeResponse = {
  access_token: string
  refresh_token?: string
  expires_in: number
  scope?: string
  token_type?: string
  account?: {
    uuid: string
    email_address?: string
  }
  organization?: {
    uuid: string
  }
}

/** Raw profile response from `/api/oauth/profile`. */
export type OAuthProfileResponse = {
  account: {
    uuid: string
    email?: string
    display_name?: string
    created_at?: string
    /** Entitlements reported by the profile endpoint. */
    has_claude_max?: boolean
    has_claude_pro?: boolean
  }
  organization: {
    uuid: string
    organization_type?: string
    rate_limit_tier?: RateLimitTier
    has_extra_usage_enabled?: boolean
    billing_type?: BillingType
    subscription_created_at?: string
  }
}

/** Raw roles response from the roles endpoint. */
export type UserRolesResponse = {
  organization_role?: string
  workspace_role?: string
  organization_name?: string
}

/** Referral campaign identifier, e.g. the Fang guest pass campaign. */
export type ReferralCampaign = string

/** Reward attached to a referral campaign (v1 campaigns). */
export type ReferrerRewardInfo = {
  /** ISO 4217 currency code, e.g. "USD". */
  currency: string
  /** Amount in the currency's minor units (cents). */
  amount_minor_units: number
}

/** Response of the referral eligibility endpoint. */
export type ReferralEligibilityResponse = {
  eligible: boolean
  referral_code_details?: {
    referral_link?: string
    campaign?: ReferralCampaign
    code?: string
  }
  referrer_reward?: ReferrerRewardInfo | null
  remaining_passes?: number
  limit?: number
}

/** Response of the referral redemptions endpoint. */
export type ReferralRedemptionsResponse = {
  redemptions?: Array<{
    redeemed_at?: string
    [key: string]: unknown
  }>
  limit?: number
}
