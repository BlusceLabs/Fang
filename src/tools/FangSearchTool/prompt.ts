export const FANG_SEARCH_TOOL_NAME = 'FangSearch'

export function getFangSearchPrompt(): string {
  return `Search web content through FangSearch, a local OpenSearch-style search engine.

FangSearch keeps a persistent local index of web results. Actions:

- crawl: run a live web search for \`query\`, index every result (url, title, snippet, date), then return the hits re-ranked by BM25 from the local engine. Use this when you need current web information.
- search: query the local index without touching the network. Either give \`query\` for a simple full-text search, or \`dsl\` with a raw OpenSearch request body for exact control:
  - match / match_phrase / term / terms / range / bool queries
  - filters (bool.filter), sorting, from/size pagination
  - aggregations, e.g. {"aggs": {"by_domain": {"terms": {"field": "domain"}}}}
  - Example: {"query": {"bool": {"must": [{"match": {"content": "sharding"}}], "filter": [{"range": {"published": {"gte": "2026-01-01"}}}]}}, "size": 5}
- index: add documents you already have (url + title/content) to the index.
- stats: cluster health, indices and shard allocation.
- refresh: make recently indexed documents searchable immediately.
- delete: remove one document by id, or drop the index entirely.

Documents live in the "web" index by default: fields url (keyword), domain (keyword), title (text), content (text), published (date), fetched_at (date). Prefer crawl over repeated live searches for the same topic - the local index is fast and keeps working offline.`
}
