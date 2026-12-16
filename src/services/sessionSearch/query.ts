/**
 * Small, deterministic query engine for past-session search.
 *
 * Supports bare words (OR by default), quoted "exact phrases", prefix*
 * wildcards, AND, OR, NOT, -excluded words and parentheses. Matching is
 * accent- and case-insensitive.
 */

export type QueryNode =
  | { type: 'term'; value: string; prefix: boolean }
  | { type: 'phrase'; value: string }
  | { type: 'not'; child: QueryNode }
  | { type: 'and'; left: QueryNode; right: QueryNode }
  | { type: 'or'; left: QueryNode; right: QueryNode }

type QueryToken =
  | { type: 'term'; value: string; prefix: boolean }
  | { type: 'phrase'; value: string }
  | { type: 'and' | 'or' | 'not' | 'lparen' | 'rparen' }

export function foldText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

function tokenizeQuery(input: string): QueryToken[] {
  const tokens: QueryToken[] = []
  let index = 0
  while (index < input.length) {
    const char = input[index]!
    if (/\s/.test(char)) {
      index++
      continue
    }
    if (char === '(') {
      tokens.push({ type: 'lparen' })
      index++
      continue
    }
    if (char === ')') {
      tokens.push({ type: 'rparen' })
      index++
      continue
    }
    if (char === '"') {
      const end = input.indexOf('"', index + 1)
      if (end === -1) {
        const rest = foldText(input.slice(index + 1)).trim()
        if (rest) tokens.push({ type: 'phrase', value: rest })
        break
      }
      const phrase = foldText(input.slice(index + 1, end)).trim()
      if (phrase) tokens.push({ type: 'phrase', value: phrase })
      index = end + 1
      continue
    }
    let end = index
    while (end < input.length && !/[\s()]/.test(input[end]!)) end++
    let word = input.slice(index, end)
    index = end
    if (word === '-') continue
    if (word.startsWith('-') && word.length > 1) {
      tokens.push({ type: 'not' })
      word = word.slice(1)
    }
    const upper = word.toUpperCase()
    if (upper === 'AND') {
      tokens.push({ type: 'and' })
      continue
    }
    if (upper === 'OR') {
      tokens.push({ type: 'or' })
      continue
    }
    if (upper === 'NOT') {
      tokens.push({ type: 'not' })
      continue
    }
    const prefix = word.endsWith('*') && word.length > 1
    const value = foldText(prefix ? word.slice(0, -1) : word)
    if (value) tokens.push({ type: 'term', value, prefix })
  }
  return tokens
}

function startsOperand(token: QueryToken | undefined): boolean {
  return (
    token !== undefined &&
    (token.type === 'term' || token.type === 'phrase' || token.type === 'not' || token.type === 'lparen')
  )
}

/** Parse a query string into an AST. Returns null when there are no terms. */
export function parseQuery(input: string): QueryNode | null {
  const raw = tokenizeQuery(input)
  // Adjacent positive operands default to OR; an exclusion after an operand
  // (NOT or -term) combines with AND NOT.
  const tokens: QueryToken[] = []
  for (const token of raw) {
    const previous = tokens.at(-1)
    if (
      previous !== undefined &&
      (previous.type === 'term' ||
        previous.type === 'phrase' ||
        previous.type === 'rparen')
    ) {
      if (token.type === 'not') {
        tokens.push({ type: 'and' })
      } else if (
        token.type === 'term' ||
        token.type === 'phrase' ||
        token.type === 'lparen'
      ) {
        tokens.push({ type: 'or' })
      }
    }
    tokens.push(token)
  }
  if (!tokens.some(t => t.type === 'term' || t.type === 'phrase')) return null

  let position = 0
  const peek = (): QueryToken | undefined => tokens[position]

  function parseOr(): QueryNode | null {
    let left = parseAnd()
    while (peek()?.type === 'or') {
      position++
      const right = parseAnd()
      if (!right) continue
      left = left ? { type: 'or', left, right } : right
    }
    return left
  }

  function parseAnd(): QueryNode | null {
    let left = parseUnary()
    while (peek()?.type === 'and') {
      position++
      const right = parseUnary()
      if (!right) continue
      left = left ? { type: 'and', left, right } : right
    }
    return left
  }

  function parseUnary(): QueryNode | null {
    const token = peek()
    if (token?.type === 'not') {
      position++
      const child = parseUnary()
      return child ? { type: 'not', child } : null
    }
    if (token?.type === 'lparen') {
      position++
      const inner = parseOr()
      if (peek()?.type === 'rparen') position++
      return inner
    }
    if (token?.type === 'term') {
      position++
      return { type: 'term', value: token.value, prefix: token.prefix }
    }
    if (token?.type === 'phrase') {
      position++
      return { type: 'phrase', value: token.value }
    }
    return null
  }

  return parseOr()
}

export function tokenizeWords(foldedText: string): string[] {
  return foldedText.match(/[\p{L}\p{N}_]+/gu) ?? []
}

function hasCjk(value: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)
}

function matchLeaf(
  node: Extract<QueryNode, { type: 'term' } | { type: 'phrase' }>,
  foldedText: string,
  tokens: readonly string[],
): boolean {
  if (node.type === 'phrase') {
    return foldedText.includes(node.value)
  }
  if (node.prefix) {
    return tokens.some(token => token.startsWith(node.value))
  }
  if (tokens.includes(node.value)) return true
  return hasCjk(node.value) ? foldedText.includes(node.value) : false
}

export function evaluateQuery(
  node: QueryNode,
  foldedText: string,
  tokens: readonly string[] = tokenizeWords(foldedText),
): boolean {
  switch (node.type) {
    case 'term':
    case 'phrase':
      return matchLeaf(node, foldedText, tokens)
    case 'not':
      return !evaluateQuery(node.child, foldedText, tokens)
    case 'and':
      return (
        evaluateQuery(node.left, foldedText, tokens) &&
        evaluateQuery(node.right, foldedText, tokens)
      )
    case 'or':
      return (
        evaluateQuery(node.left, foldedText, tokens) ||
        evaluateQuery(node.right, foldedText, tokens)
      )
  }
}

export type PositiveLiteral = {
  kind: 'term' | 'prefix' | 'phrase'
  value: string
  key: string
}

/** Positive literals outside NOT, used for scoring and snippets. */
export function positiveLiterals(node: QueryNode): PositiveLiteral[] {
  const literals: PositiveLiteral[] = []
  const seen = new Set<string>()
  const visit = (current: QueryNode): void => {
    switch (current.type) {
      case 'term': {
        const kind = current.prefix ? 'prefix' : 'term'
        const key = `${kind}:${current.value}`
        if (!seen.has(key)) {
          seen.add(key)
          literals.push({ kind, value: current.value, key })
        }
        return
      }
      case 'phrase': {
        const key = `phrase:${current.value}`
        if (!seen.has(key)) {
          seen.add(key)
          literals.push({ kind: 'phrase', value: current.value, key })
        }
        return
      }
      case 'not':
        return
      case 'and':
      case 'or':
        visit(current.left)
        visit(current.right)
    }
  }
  visit(node)
  return literals
}

export function literalMatches(
  literal: PositiveLiteral,
  foldedText: string,
  tokens: readonly string[],
): boolean {
  if (literal.kind === 'phrase') return foldedText.includes(literal.value)
  if (literal.kind === 'prefix') {
    return tokens.some(token => token.startsWith(literal.value))
  }
  if (tokens.includes(literal.value)) return true
  return hasCjk(literal.value) ? foldedText.includes(literal.value) : false
}
