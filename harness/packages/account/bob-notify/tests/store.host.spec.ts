/** The saved robots and remote-stop credentials live in one credential record. */
import { expect, it, vi } from 'vitest'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import { NOTIFY_CREDENTIAL_KEY, NotifySecretStore } from '../src/store.ts'

function memory(initial?: CredentialRecord) {
  let record = initial
  const provider = {
    readRecord: vi.fn((_key: string) => Promise.resolve(record)),
    modifyRecord: vi.fn(async (_key: string, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      record = await mutate(record)
      return record
    }),
  }
  return { provider, current: () => record, credentials: provider as Pick<CredentialProvider, 'readRecord' | 'modifyRecord'> as CredentialProvider }
}

const TARGET = { id: 'a', kind: 'wecom' as const, url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k' }

it('reads nothing from an absent record and writes changes as a grant', async () => {
  const store = memory()
  const warn = vi.fn()
  const secrets = new NotifySecretStore(store.credentials, warn)
  await expect(secrets.read()).resolves.toEqual({ targets: [] })
  await expect(secrets.modify(current => ({ ...current, targets: [TARGET], remoteStop: { clientId: 'id', clientSecret: 'secret' } })))
    .resolves.toEqual({ targets: [TARGET], remoteStop: { clientId: 'id', clientSecret: 'secret' } })
  expect(store.provider.modifyRecord).toHaveBeenCalledWith(NOTIFY_CREDENTIAL_KEY, expect.any(Function))
  expect(store.current()).toEqual({ kind: 'grant', payload: { targets: [TARGET], remoteStop: { clientId: 'id', clientSecret: 'secret' } } })
  await expect(secrets.read()).resolves.toEqual({ targets: [TARGET], remoteStop: { clientId: 'id', clientSecret: 'secret' } })
  expect(warn).not.toHaveBeenCalled()
})

it('ignores a record that does not hold the settings and reports it', async () => {
  const warn = vi.fn()
  for (const record of [
    { kind: 'grant', payload: { targets: [{ ...TARGET, extra: true }] } },
    { kind: 'api-key', key: 'sk' },
  ] as CredentialRecord[]) {
    await expect(new NotifySecretStore(memory(record).credentials, warn).read()).resolves.toEqual({ targets: [] })
  }
  expect(warn).toHaveBeenCalledTimes(2)
  expect(warn).toHaveBeenCalledWith('bob-notify: the saved robots could not be read and are ignored')
})
