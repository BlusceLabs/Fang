export const SNIP_TOOL_NAME = 'Snip'

export const DESCRIPTION = 'Remove older messages from the model context'

export const SNIP_TOOL_PROMPT = `Remove older messages from the model's context without deleting them from the user's transcript.

Use this when the conversation has grown long and earlier turns are no longer needed: identify the message range to drop, and it is replaced by a snip boundary in the model-facing view while remaining visible to the user. Prefer this over asking the user to /compact when the dropped history has no lasting value.`
