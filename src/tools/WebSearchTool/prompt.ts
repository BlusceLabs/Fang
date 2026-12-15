import { getLocalMonthYear } from 'src/constants/common.js'

export const WEB_SEARCH_TOOL_NAME = 'WebSearch'

export function getWebSearchPrompt(): string {
  const currentMonthYear = getLocalMonthYear()
  return `
- Searches the web using the search provider the user configured (Exa, Tavily, Parallel, Firecrawl, or TinyFish)
- Provides up-to-date information for current events and recent data
- Returns result titles, URLs, and excerpts in the tool result
- Use this tool for information beyond your knowledge cutoff
- Use the correct year in queries; the current month is ${currentMonthYear}

CRITICAL REQUIREMENT - You MUST follow this:
  - After answering the user's question, you MUST include a "Sources:" section at the end of your response
  - In the Sources section, list all relevant URLs from the search results as markdown hyperlinks: [Title](URL)
  - This is MANDATORY - never skip including sources in your response
  - Example format:

    [Your answer here]

    Sources:
    - [Source Title 1](https://example.com/1)
    - [Source Title 2](https://example.com/2)

Usage notes:
  - Domain filtering is supported to include or block specific websites
  - The search provider is chosen by the user (\`/websearch\`); API providers are preferred when configured, otherwise built-in engines are used
  - Prefer a single well-phrased query over many narrow ones; result excerpts are usually enough to answer
`
}
