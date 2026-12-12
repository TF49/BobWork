/**
 * Main's page windows let a page's requests reach public network addresses and inline data only, never this computer,
 * a private or link-local network, or a reserved address, in any notation the URL parser accepts.
 */
import { expect, it } from 'vitest'
import { publicPageRequest } from '../src/page-window.ts'

it('allows public network and inline addresses', () => {
  for (const url of [
    'https://www.douyin.com/aweme/v1/web/aweme/post/', 'http://example.com/', 'wss://example.com/socket', 'data:text/plain,1',
    'blob:https://www.douyin.com/0b8c', 'about:blank', 'https://8.8.8.8/', 'https://172.32.0.1/', 'https://100.128.0.1/',
    'https://[2001:4860:4860::8888]/', 'https://[::ffff:8.8.8.8]/', 'https://[64:ff9b::808:808]/',
  ]) expect([url, publicPageRequest(url)]).toEqual([url, true])
})

it('refuses this computer, private, link-local, and reserved addresses, other schemes, and credentials', () => {
  for (const url of [
    'http://localhost:3080/', 'http://app.localhost/', 'http://127.0.0.1:9334/json', 'http://2130706433/', 'http://0x7f.1/',
    'http://0.0.0.0/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://100.64.0.1/', 'http://224.0.0.1/', 'http://255.255.255.255/',
    'http://[::1]:8080/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.0.1]/', 'http://[::127.0.0.1]/',
    'http://[64:ff9b::10.0.0.1]/', 'http://[fd00::1]/', 'http://[fc12:3456::1]/', 'http://[fe80::1]/', 'http://[ff02::1]/',
    'file:///etc/hosts', 'ftp://example.com/', 'https://user:pw@example.com/', 'not a url',
  ]) expect([url, publicPageRequest(url)]).toEqual([url, false])
})
