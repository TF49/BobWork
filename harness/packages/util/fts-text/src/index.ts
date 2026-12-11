/**
 * Search text for SQLite FTS5 indexes of Chinese and other text. The `unicode61` tokenizer keeps a run of Chinese
 * characters as one token, so an index stores each run as its overlapping two-character pieces ("开发端口" becomes
 * "开发 发端 端口") and a query is cut the same way. Other words keep their form. A `trigram` index beside it finds
 * words inside longer words, and reciprocal rank fusion joins the two rankings.
 * @module @deepseek-ai/dsh-util-fts-text
 */

const HAN = /\p{Script=Han}/u
const TOKENS = /\p{Script=Han}+|[\p{L}\p{N}_]+/gu

/**
 * Cut text into index tokens: two-character pieces of every Chinese run, a lone Chinese character as itself,
 * and every other word in lower case.
 * @param text - text to cut.
 * @returns tokens in text order, repeats kept.
 */
export function indexTokens(text: string): string[] {
  const tokens: string[] = []
  for (const run of text.toLowerCase().match(TOKENS) ?? []) {
    const chars = Array.from(run)
    if (!HAN.test(run) || chars.length === 1) {
      tokens.push(run)
      continue
    }
    for (let i = 0; i + 1 < chars.length; i++) tokens.push(chars.slice(i, i + 2).join(''))
  }
  return tokens
}

/**
 * Index text of one field: its tokens joined by spaces, for a `unicode61` column.
 * @param text - field text.
 * @returns space-joined tokens.
 */
export function indexText(text: string): string {
  return indexTokens(text).join(' ')
}

/**
 * Distinct query tokens worth matching. A lone Chinese character matches too much to rank by, so it is left
 * out unless it is the whole query.
 * @param query - search words or a question.
 * @returns distinct tokens in query order.
 */
export function queryTokens(query: string): string[] {
  const tokens = [...new Set(indexTokens(query))]
  const useful = tokens.filter(token => !(Array.from(token).length === 1 && HAN.test(token)))
  return useful.length > 0 ? useful : tokens
}

/**
 * Words of a query that also match inside longer words, such as `kill` inside `pkill`: words of at least three
 * characters that contain no Chinese character.
 * @param query - search words or a question.
 * @returns distinct lower-case words.
 */
export function substringWords(query: string): string[] {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])
    .filter(word => !HAN.test(word) && Array.from(word).length >= 3)
  return [...new Set(words)]
}

/**
 * Quote one term as an FTS5 string, so that no character of it is query syntax.
 * @param term - token or word.
 * @returns the quoted term.
 */
export function ftsString(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

/**
 * Join ranked id lists by reciprocal rank fusion with the usual constant of 60.
 * @param lists - id lists, best first.
 * @returns ids by fused score, best first.
 */
export function fuseRankings<T>(...lists: readonly (readonly T[])[]): T[] {
  const scores = new Map<T, number>()
  for (const list of lists) {
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank + 1))
    })
  }
  return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}
