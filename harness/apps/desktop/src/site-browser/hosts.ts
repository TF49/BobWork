/**
 * The names and addresses Main's site browser accepts: browser profiles, the domain names a request allows, and the
 * HTTPS addresses on them. The request parser and the site windows judge them with these same functions.
 */

/** Browser profile names. */
const PROFILE = /^[a-z0-9][a-z0-9-]{0,31}$/u

/** Lowercase domain name of at least two labels whose last label is not numeric, so no IPv4 address matches. */
const DOMAIN_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?=[a-z0-9-]*[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

/** Prefix of every site browser session partition; the profile follows it. */
export const SITE_PARTITION_PREFIX = 'persist:bob-site-'

/**
 * @param value - a profile name from a request.
 * @returns whether it is a profile name: 1–32 lowercase letters, digits, and hyphens, not starting with a hyphen.
 */
export function isSiteProfile(value: string): boolean {
  return PROFILE.test(value)
}

/**
 * @param profile - a valid profile name.
 * @returns the persistent session partition of the profile.
 */
export function sitePartition(profile: string): string {
  return SITE_PARTITION_PREFIX + profile
}

/**
 * @param value - an allowed host from a request.
 * @returns whether it is a lowercase domain name of at least two labels other than `localhost` and its subdomains.
 */
export function isSiteDomainName(value: string): boolean {
  return DOMAIN_NAME.test(value) && value !== 'localhost' && !value.endsWith('.localhost')
}

/**
 * @param value - an address.
 * @returns the parsed address when it is HTTPS without user name or password; otherwise undefined.
 */
export function siteHttpsUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === 'https:' && url.username === '' && url.password === '' ? url : undefined
}

/**
 * @param value - an address.
 * @param allowedHosts - validated domain names.
 * @returns whether the address is HTTPS without user name or password, on one of the hosts or a subdomain of one.
 */
export function onSiteHosts(value: string, allowedHosts: readonly string[]): boolean {
  const url = siteHttpsUrl(value)
  return url !== undefined && allowedHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
}
