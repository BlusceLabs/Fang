// Content for the claude-api bundled skill.
// The original .md assets are not part of this snapshot; placeholders keep
// the skill registered and runnable.

// @[MODEL LAUNCH]: Update the model IDs/names below.
export const SKILL_MODEL_VARS = {
  OPUS_ID: 'claude-opus-4-6',
  OPUS_NAME: 'Claude Opus 4.6',
  SONNET_ID: 'claude-sonnet-4-6',
  SONNET_NAME: 'Claude Sonnet 4.6',
  HAIKU_ID: 'claude-haiku-4-5',
  HAIKU_NAME: 'Claude Haiku 4.5',
  // Previous Sonnet ID
  PREV_SONNET_ID: 'claude-sonnet-4-5',
} satisfies Record<string, string>

export const SKILL_PROMPT: string = `# Claude API reference

Reference documentation for the Claude API is bundled with this skill.`

export const SKILL_FILES: Record<string, string> = {}
