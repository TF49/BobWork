/** bob-notify booted through the Loader on the production headless profile: a finished turn shows a system notification. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '../src/index.ts'
import { NOTIFICATIONS } from './fixtures/notifier.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-notify.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

describe('bob-notify through the production headless profile', () => {
  it('notifies the finished turn with its request and duration, and answers the task-list command', async () => {
    let notifications: { title: string; body: string }[] = []
    let answer = ''
    const { stderr } = await runLoaderSmoke({
      label: 'bob-notify headless smoke',
      tempDirPrefix: 'bob-notify-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (dir) => {
        notifications = (await readFile(join(dir, NOTIFICATIONS), 'utf8')).trimEnd().split('\n')
          .map(line => JSON.parse(line) as { title: string; body: string })
        answer = await readFile(join(dir, 'answer.txt'), 'utf8')
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.title).toBe('Task finished')
    expect(notifications[0]?.body).toMatch(/^Write the weekly report\., took \d+ s$/)
    expect(answer).toBe('No task is running.')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
