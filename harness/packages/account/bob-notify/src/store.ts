/** The saved group robots and remote-stop credentials, kept as one credential record. */
import { z } from 'zod'
import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { ImTarget } from './im.ts'

/** Address of the record in the credential store. */
export const NOTIFY_CREDENTIAL_KEY = credentialKey('bob-notify', 'im')

const settingsSchema = z.object({
  targets: z.array(z.object({
    id: z.string().min(1),
    kind: z.enum(['wecom', 'feishu', 'dingtalk']),
    url: z.string().min(1),
    secret: z.string().min(1).exactOptional(),
  }).strict()),
  remoteStop: z.object({ clientId: z.string().min(1), clientSecret: z.string().min(1) }).strict().exactOptional(),
}).strict()

/** Everything the record holds. */
export interface NotifySecrets {
  readonly targets: readonly ImTarget[]
  readonly remoteStop?: { readonly clientId: string; readonly clientSecret: string }
}

const EMPTY: NotifySecrets = { targets: [] }

/**
 * Read the record's payload.
 * @param payload - the stored grant payload.
 * @returns the settings, or none when the payload does not hold them.
 */
function decode(payload: unknown): NotifySecrets | undefined {
  const parsed = settingsSchema.safeParse(payload)
  return parsed.success ? parsed.data : undefined
}

/** Reads and changes the record through the credential store's serialized writes. */
export class NotifySecretStore {
  /**
   * @param credentials - the credential store.
   * @param warn - reports a record that does not hold settings.
   */
  constructor(private readonly credentials: CredentialProvider, private readonly warn: (message: string) => void) {}

  /**
   * Read the saved notification settings.
   * @returns the saved settings; none when the record is absent or unreadable.
   */
  async read(): Promise<NotifySecrets> {
    const record = await this.credentials.readRecord(NOTIFY_CREDENTIAL_KEY)
    return this.settingsOf(record)
  }

  /**
   * Change the settings in one serialized write.
   * @param change - the new settings from the current ones.
   * @returns the settings as written.
   */
  async modify(change: (current: NotifySecrets) => NotifySecrets): Promise<NotifySecrets> {
    let written = EMPTY
    await this.credentials.modifyRecord(NOTIFY_CREDENTIAL_KEY, (current) => {
      written = change(this.settingsOf(current))
      return Promise.resolve({ kind: 'grant', payload: written })
    })
    return written
  }

  private settingsOf(record: Awaited<ReturnType<CredentialProvider['readRecord']>>): NotifySecrets {
    if (record === undefined) return EMPTY
    const settings = record.kind === 'grant' ? decode(record.payload) : undefined
    if (settings === undefined) this.warn('bob-notify: the saved robots could not be read and are ignored')
    return settings ?? EMPTY
  }
}
