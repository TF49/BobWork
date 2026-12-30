import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

it('boots Swarm, Usage and Notify on production Session services through Loader', async () => {
  const driver = fileURLToPath(new URL('./fixtures/loader.ts', import.meta.url))
  let result: unknown
  const { stderr } = await runLoaderSmoke({
    label: 'swarm headless wiring', tempDirPrefix: 'swarm-production-', binScript: driver, libBinScript: driver,
    tsconfigPath: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)),
    configPath: fileURLToPath(new URL('./fixtures/swarm.patch.yml', import.meta.url)),
    inspect: async (cwd) => { result = JSON.parse(await readFile(join(cwd, 'result.json'), 'utf8')) },
  })
  expect(stderr).not.toContain('UNHANDLED')
  expect(result).toEqual({ live: true, room: true, missing: [] })
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
