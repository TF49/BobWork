/**
 * Main's endpoint of the `site-browser` exchange on each Desktop Host child-process channel. Host messages are
 * untrusted: this module validates the envelope and the request, including the profile name, the allowed hosts, that
 * every address is HTTPS on an allowed host, and every limit, before Main's site windows see them.
 */
import { z } from 'zod'
import type { SiteBrowserHostMessage, SiteBrowserHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from '../host-process.ts'
import { createHostRequestChannel } from '../host-request-channel.ts'
import { isSiteDomainName, isSiteProfile, onSiteHosts, siteHttpsUrl } from './hosts.ts'

const SITE_BROWSER_MESSAGE = 'site-browser' satisfies SiteBrowserHostMessage['type']

/** Longest body a capture may keep per response: 8 MiB. */
const MAX_BODY_BYTES = 8 * 1024 * 1024

/** Most body bytes one capture may keep in all, as `maxResponses × maxBodyBytes`: 64 MiB. */
const MAX_CAPTURE_BYTES = 64 * 1024 * 1024

const profile = z.string().refine(isSiteProfile, { message: 'not a browser profile name' })
const address = z.string().max(4096)
const allowedHosts = z.array(z.string().refine(isSiteDomainName, { message: 'not a domain name' })).min(1).max(16)
const timeoutMs = z.number().int().min(1).max(120_000)
const scrolls = z.number().int().min(0).max(20).exactOptional()

/** @returns whether an address is HTTPS without credentials on a domain name. */
function onDomainName(value: string): boolean {
  const url = siteHttpsUrl(value)
  return url !== undefined && isSiteDomainName(url.hostname)
}

/** Adds an issue unless the request's address is on one of its allowed hosts. */
function onAllowedHost(request: { url: string; allowedHosts: string[] }, context: z.RefinementCtx): void {
  if (!onSiteHosts(request.url, request.allowedHosts)) {
    context.addIssue({ code: 'custom', path: ['url'], message: 'not an HTTPS address on an allowed host' })
  }
}

const target = { profile, url: address, allowedHosts }

const hostRequest = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('load'), ...target, timeoutMs, scrolls,
    readySelector: z.string().min(1).max(1024).exactOptional(),
  }).superRefine(onAllowedHost),
  z.object({
    op: z.literal('capture'), ...target, timeoutMs, scrolls,
    patterns: z.array(z.string().min(1).max(512)).min(1).max(8),
    maxResponses: z.number().int().min(1).max(50),
    maxBodyBytes: z.number().int().min(1).max(MAX_BODY_BYTES),
  }).superRefine((request, context) => {
    onAllowedHost(request, context)
    if (request.maxResponses * request.maxBodyBytes > MAX_CAPTURE_BYTES) {
      context.addIssue({ code: 'custom', path: ['maxBodyBytes'], message: 'maxResponses × maxBodyBytes exceeds 64 MiB' })
    }
  }),
  z.object({
    op: z.literal('cookies'), profile,
    url: address.refine(onDomainName, { message: 'not an HTTPS address on a domain name' }),
  }),
  z.object({ op: z.literal('show'), ...target }).superRefine(onAllowedHost),
  z.object({ op: z.literal('clear'), profile }),
])

/**
 * Parse a Host site browser request received over the child-process channel.
 * @param value - Untrusted request payload.
 * @returns The validated request; throws for any other value.
 */
export function parseSiteBrowserHostRequest(value: unknown): SiteBrowserHostRequest {
  return hostRequest.parse(value)
}

/**
 * Route `site-browser` messages from each Host process to Main's site windows.
 * @param handle - Runs a validated request and returns its reply value.
 * @returns A Host channel that claims `site-browser` messages and replies to each by `requestId`. A malformed envelope
 *   fails and terminates the Host; an invalid request, a failed one, or any request while the Host is stopping gets an
 *   error reply.
 */
export function createSiteBrowserChannel(handle: (request: SiteBrowserHostRequest) => Promise<unknown>): DesktopHostChannel {
  return createHostRequestChannel({ type: SITE_BROWSER_MESSAGE, label: 'Desktop site browser', parse: parseSiteBrowserHostRequest, handle })
}
