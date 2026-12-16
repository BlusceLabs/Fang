export const SESSION_SEARCH_PROMPT = `Find and read Fang's past sessions on this machine.

Actions:
- action "search" (default): full-text search over session titles and user/assistant messages in the current project. Omit query to list sessions, most recently updated first. Use scope "all" to search every project and directory to filter by project path.
- action "read": read messages from one session_id (returned by search). Pass message_id from a search match to jump to that message; direction "around" (default), "before" or "after" pages relative to it. Without message_id, read returns the newest messages, or the oldest with direction "after". Use the returned older/newer cursors as message_id to keep paging without repeats.

Search query syntax:
- plain words match any word (OR by default), ranked by match quality and word rarity
- "exact phrase" matches a phrase; prefix* matches word prefixes
- AND, OR, NOT and -word exclusions are supported

Notes:
- Search includes history from before context compaction.
- Pass full: true when reading to see complete tool inputs/outputs and meta messages.
- This tool is read-only and only reads local session transcript files.`;
