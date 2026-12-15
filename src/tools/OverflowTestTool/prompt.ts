export const OVERFLOW_TEST_TOOL_NAME = 'OverflowTest'

export const DESCRIPTION =
  'Generate oversized output to exercise overflow handling'

export const PROMPT = `Test-only tool. Emits a large amount of text (and optionally structured content) so output truncation, disk persistence and permission-overflow paths can be exercised end to end. It is not meant to be used for real work and is only registered when the OVERFLOW_TEST_TOOL feature is on.`
