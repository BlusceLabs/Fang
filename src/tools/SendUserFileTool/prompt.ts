export const SEND_USER_FILE_TOOL_NAME = 'SendUserFile'

export const DESCRIPTION = 'Send a file to the user'

export const SEND_USER_FILE_TOOL_PROMPT = `Send a file to the user. The file is delivered to their client (web, mobile or CLI attachment area) so they can download or open it.

Use this when you produced an artifact the user should keep: a report, an image, a diff export, a generated document. Provide the path to an existing file; the file's contents are not returned to you, so keep a copy of anything you still need.`
