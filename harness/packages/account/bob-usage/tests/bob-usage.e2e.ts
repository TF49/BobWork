/**
 * bob-usage booted through the Loader on the production headless profile with the production Bob account against the
 * mock Bob API site: a turn's request recorded from the site's request id, matched with the site's log, and the log,
 * daily usage and CSV read back.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-usage.patch.yml', import.meta.url))
const mockSite = fileURLToPath(new URL('../../bob-account/tests/fixtures/mock-bob-site.mjs', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

/** A loopback port no listener holds at the moment it is returned. */
async function freePort(): Promise<number> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

interface Result {
  readonly open: boolean
  readonly access: { readonly status: string; readonly keyName?: string }
  readonly records: readonly { readonly requestId: string; readonly quota?: number; readonly model: string; readonly provider: string }[]
  readonly logs: {
    readonly status: string
    readonly rows: readonly { readonly requestId: string; readonly keyName: string; readonly model: string }[]
    readonly keyName?: string
  }
  readonly daily: {
    readonly status: string
    readonly models: readonly { readonly model: string; readonly requests: number }[]
    readonly onlyBobWork: boolean
  }
  readonly csv: { readonly status: string; readonly csv: string; readonly rows: number }
  readonly assistant: number
}

describe('bob-usage through the production headless profile', () => {
  it('records the request of a turn on the Bob route, matches it with the site log, and reads the log, daily usage and CSV', async () => {
    const port = await freePort()
    const origin = `http://127.0.0.1:${String(port)}`
    const site = spawn(process.execPath, [mockSite, String(port)], {
      env: { ...process.env, MOCK_SEED_SESSION: 'refresh-e2e:sid-e2e', MOCK_POW_BITS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    site.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    site.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    try {
      while (!output.includes('listening on')) await once(site.stdout, 'data')
      let result: Result | undefined
      const { stderr } = await runLoaderSmoke({
        label: 'bob-usage headless smoke',
        tempDirPrefix: 'bob-usage-e2e-',
        binScript: driver,
        libBinScript: driver,
        configPath,
        tsconfigPath: repoTsconfig,
        env: { BOB_USAGE_E2E_SITE: origin },
        inspect: async (cwd) => { result = JSON.parse(await readFile(join(cwd, 'result.json'), 'utf8')) as Result },
      })
      expect(stderr).not.toContain('UNHANDLED')
      if (result === undefined) throw new Error(`no result; site log:\n${output}`)
      expect(result.assistant).toBe(1)
      expect(result.access.status).toBe('ready')
      // Prices come from the account model listing; /api/pricing is only read on a site without it.
      expect(output).toContain('GET /api/user/self/models -> 200')
      expect(output).not.toContain('GET /api/pricing')
      const keyName = result.access.keyName
      expect(result.records.length).toBeGreaterThan(0)
      expect(result.open).toBe(false)
      for (const record of result.records) {
        expect(record).toMatchObject({ provider: 'bob', quota: expect.any(Number) as number })
        expect(result.logs.rows.map(row => row.requestId)).toContain(record.requestId)
        expect(result.csv.csv).toContain(record.requestId)
      }
      expect(result.logs).toMatchObject({ status: 'listed', keyName })
      expect(result.logs.rows.every(row => row.keyName === keyName)).toBe(true)
      expect(result.daily).toMatchObject({ status: 'listed', onlyBobWork: true })
      expect(result.daily.models.find(model => model.model === 'deepseek-chat')?.requests).toBe(result.records.filter(record => record.model === 'deepseek-chat').length)
      expect(result.csv).toMatchObject({ status: 'exported', rows: result.logs.rows.length })
    } finally {
      site.kill()
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
