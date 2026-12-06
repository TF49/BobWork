/**
 * Choice of the image models one generation may use.
 *
 * @module
 */

/**
 * Order the listed models a generation may use.
 * @param ids - model IDs the key listed, in the site's order.
 * @param patterns - model ID patterns in order of preference.
 * @returns every ID a pattern matches, the matches of an earlier pattern first; among the matches of one pattern the
 * shortest ID comes first, then the others by name. No ID appears twice.
 */
export function imageModelOrder(ids: readonly string[], patterns: readonly RegExp[]): string[] {
  const ordered: string[] = []
  for (const pattern of patterns) {
    const matches = [...new Set(ids)].filter(id => pattern.test(id) && !ordered.includes(id))
    matches.sort((left, right) => left.length - right.length || left.localeCompare(right, 'en', { numeric: true }))
    ordered.push(...matches)
  }
  return ordered
}
