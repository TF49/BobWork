/**
 * Credential detection for memory text. Memories are plain files that every later request of the project
 * carries, so a memory never holds a key, token, password, or private key; a write that contains one is
 * refused instead of masked, and the writer is told which kind it found.
 */

const SECRET_PATTERNS: readonly (readonly [label: string, pattern: RegExp])[] = [
  ['private key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/],
  ['API key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['GitHub token', /\b(?:gh[opusr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['JSON Web Token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
  ['password in a URL', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{1,64}:[^\s/@]{1,128}@/i],
  ['credential value', /(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|密码|口令|密钥|令牌)\s*[:=：]\s*["'“]?[^\s"'”]{6,}/i],
]

/**
 * Find the first credential in a text.
 * @param text - text about to be stored.
 * @returns a short name of the kind of credential found, or `undefined` when none is found.
 */
export function findSecret(text: string): string | undefined {
  for (const [label, pattern] of SECRET_PATTERNS) {
    if (pattern.test(text)) return label
  }
  return undefined
}
