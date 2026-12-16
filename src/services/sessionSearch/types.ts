export type SessionSummary = {
  sessionId: string
  title: string
  directory: string
  created: string
  updated: string
}

export type SessionSearchMatch = {
  messageId?: string
  type: 'title' | 'user' | 'assistant'
  timestamp: string
  snippet: string
}

export type SessionSearchResult = SessionSummary & {
  matches: SessionSearchMatch[]
  score: number
}

export type SessionSearchOutput = {
  results?: SessionSearchResult[]
  sessions?: SessionSummary[]
  next?: number
}

export type ToolCallDetail = {
  name: string
  input: string
  output?: string
  error?: string
}

export type SessionReadMessage = {
  messageId: string
  type: 'user' | 'assistant'
  timestamp: string
  text?: string
  calls?: Array<string | ToolCallDetail>
}

export type SessionReadOutput = {
  session: SessionSummary
  older?: string
  newer?: string
  messages: SessionReadMessage[]
}
