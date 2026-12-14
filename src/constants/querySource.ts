/**
 * Identifies who initiated a model query. Used for analytics, prompt-cache
 * tracking, retry policy and compaction decisions.
 *
 * `repl_main_thread` covers the interactive session (with an output-style
 * suffix when a non-default style is active) and `agent:*` covers subagents.
 */
export type QuerySource =
  // Interactive REPL
  | 'repl_main_thread'
  | `repl_main_thread:outputStyle:${string}`
  // SDK / programmatic entrypoints
  | 'sdk'
  // Subagents
  | 'agent:custom'
  | 'agent:default'
  | 'agent:builtin'
  | `agent:builtin:${string}`
  // Compaction
  | 'compact'
  | 'session_memory'
  | 'marble_origami'
  // Hooks
  | 'hook_agent'
  | 'hook_prompt'
  | 'verification_agent'
  // Side queries and classifiers
  | 'side_question'
  | 'permission_explainer'
  | 'session_search'
  | 'model_validation'
  | 'auto_mode'
  | 'auto_mode_critique'
  | 'bash_classifier'
  | 'bash_extract_prefix'
  | 'mcp_datetime_parse'
  // Background / summary work
  | 'away_summary'
  | 'auto_dream'
  | 'agent_summary'
  | 'extract_memories'
  | 'magic_docs'
  | 'prompt_suggestion'
  | 'speculation'
  | 'insights'
  | 'feedback'
  | 'generate_session_title'
  | 'rename_generate_name'
  | 'teleport_generate_title'
  | 'tool_use_summary_generation'
  | 'task_summary'
  | 'memdir_relevance'
  | 'skill_improvement_apply'
  | 'skill_improvement'
  | 'agent_creation'
  // Tools
  | 'web_search_tool'
  | 'web_fetch_apply'
  | 'chrome_mcp'
