/** The site's signed catalog: version order, configured keys, and verification of signature and manifest. */
import { describe, expect, it } from 'vitest'
import { compareVersions, isVersion, keyIdOf, publicKeys, verifyCatalog } from '../src/catalog.ts'
import { signedCatalog, signingKey } from './fixtures/skill-fixtures.ts'

const ENTRY = {
  id: 'ppt-outline', title: 'PPT 大纲', summary: 's', category: '办公', tags: ['PPT'], version: '1.0.0',
  sha256: 'a'.repeat(64), size: 10, url: '/api/skills/packages/ppt-outline/1.0.0',
}

describe('versions', () => {
  it('accepts semantic versions without build metadata', () => {
    expect(isVersion('1.2.3')).toBe(true)
    expect(isVersion('1.2.3-beta.1')).toBe(true)
    expect(isVersion('1.2')).toBe(false)
    expect(isVersion('1.2.3+build')).toBe(false)
    expect(isVersion(`1.2.3-${'a'.repeat(60)}`)).toBe(false)
  })

  it('orders versions by precedence', () => {
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0']
    for (let index = 1; index < ordered.length; index++) {
      expect(compareVersions(ordered[index - 1] as string, ordered[index] as string)).toBe(-1)
      expect(compareVersions(ordered[index] as string, ordered[index - 1] as string)).toBe(1)
    }
    expect(compareVersions('1.0.0-a.1', '1.0.0-a.1')).toBe(0)
    expect(compareVersions('1.0.0-a.b', '1.0.0-a.c')).toBe(-1)
    expect(compareVersions('1.0.0-a.c', '1.0.0-a.b')).toBe(1)
    expect(compareVersions('1.0.0-1', '1.0.0-a')).toBe(-1)
    expect(() => compareVersions('1.0', '1.0.0')).toThrow('bob-skills: "1.0" is not a semantic version')
  })
})

describe('keys', () => {
  it('reads keys whose id matches', () => {
    const key = signingKey()
    expect(keyIdOf(Buffer.from(key.publicKey, 'base64'))).toBe(key.id)
    expect([...publicKeys({ [key.id]: key.publicKey }).keys()]).toEqual([key.id])
  })

  it('refuses a key that is not 32 bytes of base64 or carries another id', () => {
    const key = signingKey()
    expect(() => publicKeys({ [key.id]: 'not base64!' })).toThrow(`bob-skills: catalog key ${key.id} is not a base64 32-byte Ed25519 public key`)
    expect(() => publicKeys({ [key.id]: Buffer.alloc(16).toString('base64') })).toThrow('is not a base64 32-byte Ed25519 public key')
    expect(() => publicKeys({ other: key.publicKey })).toThrow(`bob-skills: catalog key other has id ${key.id}`)
  })
})

describe('verification', () => {
  const key = signingKey()
  const keys = publicKeys({ [key.id]: key.publicKey })

  it('returns the skills of a catalog a trusted key signed', () => {
    const data = signedCatalog(key, { version: 3, issued_at: 100, skills: [ENTRY] })
    expect(verifyCatalog(data, keys)).toEqual({ version: 3, issuedAt: 100, skills: [ENTRY] })
  })

  it('refuses everything else', () => {
    const reason = (data: unknown) => {
      const result = verifyCatalog(data, keys)
      return 'reason' in result ? result.reason : 'verified'
    }
    const other = signingKey()
    const good = signedCatalog(key, { version: 1, issued_at: 1, skills: [] })
    expect(reason({ manifest: 'x' })).toBe('the catalog answer has no manifest and signature')
    expect(reason(signedCatalog(other, { version: 1, issued_at: 1, skills: [] }))).toBe(`the catalog is signed with key ${other.id}, which is not trusted`)
    expect(reason({ ...good, manifest: `${good.manifest} ` })).toBe('the catalog signature does not verify')
    expect(reason({ ...good, signature: 'AAAA' })).toBe('the catalog signature does not verify')
    expect(reason(signedCatalog(key, 'not json'))).toBe('the signed manifest is not JSON')
    expect(reason(signedCatalog(key, { version: 1, issued_at: 1, skills: [{ ...ENTRY, id: 'Bad Id' }] }))).toMatch(/^the signed manifest is malformed: /)
    expect(reason(signedCatalog(key, { version: 1, issued_at: 1, skills: [ENTRY, ENTRY] }))).toBe('the signed manifest lists a skill twice')
  })
})
