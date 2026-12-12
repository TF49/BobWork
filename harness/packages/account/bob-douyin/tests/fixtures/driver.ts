#!/usr/bin/env node
/**
 * Test driver: boots the headless profile with the bob-douyin row while Douyin's detail endpoint and media host are
 * answered in this process, runs one turn whose model analyzes a shared link with `douyin_analyze`, and records the
 * Douyin requests it answered in `douyin-requests.json`.
 */

import { writeFile } from 'node:fs/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '@deepseek-ai/dsh-bob-douyin'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'
import { SHARED, SHARED_VIDEO_BYTES } from './mock-llm.ts'
import { detailAnswer, videoUrl } from './works.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('bob-douyin driver requires a config path')

const requests: string[] = []
const network = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString())
  if (url.hostname.endsWith('amemv.com') || url.hostname.endsWith('snssdk.com')) {
    requests.push(`${url.hostname}${url.pathname}`)
    const detail = url.pathname === '/aweme/v1/aweme/detail/' && url.searchParams.get('aweme_id') === SHARED
    return detail ? new Response(detailAnswer(SHARED), { headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 })
  }
  if (url.href === videoUrl(SHARED)) {
    requests.push(url.href)
    const headers = { 'content-type': 'video/mp4', 'content-length': String(SHARED_VIDEO_BYTES) }
    return new Response(new Uint8Array(SHARED_VIDEO_BYTES), { headers })
  }
  return await network(input, init)
}

const ctx = await bootProductionProfile({
  binName: 'bob-douyin-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
try {
  if (ctx.get('bobDouyin') === undefined) throw new Error('bob-douyin is not mounted')
  await runFixtureTurn(ctx, { task: '帮我分析这个抖音视频' })
} finally {
  await ctx.fiber.dispose()
  await writeFile('douyin-requests.json', JSON.stringify(requests))
}
