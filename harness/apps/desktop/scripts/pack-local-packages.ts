/** Stage local-branded DSH packages for unsigned Desktop builds without a publication record. */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  readClientBuildRecord,
  repositoryClientBuildEnvironment,
  resolveClientBuildEnvironment,
} from '../../../scripts/client-build-environment.ts'
import { pnpmInvocation } from '../../../scripts/pnpm-invocation.ts'
import { releaseFamily } from '../../../scripts/release/families.ts'
import { packFamilyMembers, parsePackConcurrency } from '../../../scripts/release/pack.ts'
import { runConcurrent } from '../../../scripts/release/process.ts'

const DESKTOP_CLOSURE_ROOTS = ['@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host'] as const
const DESKTOP_HOST_PACKAGE = '@deepseek-ai/dsh-desktop-host'
const CLOSURE_SECTIONS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const

function privateDesktopClosureDirectories(root: string): string[] {
  const packages = new Map<string, { directory: string, manifest: Record<string, unknown> }>()
  for (const manifestPath of globSync(['packages/*/*/package.json', 'apps/*/package.json'], { cwd: root }).sort()) {
    const normalized = manifestPath.replaceAll('\\', '/')
    const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), 'utf8')) as Record<string, unknown>
    if (typeof manifest.name !== 'string') continue
    packages.set(manifest.name, {
      directory: normalized.slice(0, normalized.length - '/package.json'.length),
      manifest,
    })
  }
  const visited = new Set<string>()
  const queue: string[] = DESKTOP_CLOSURE_ROOTS.filter(name => packages.has(name))
  for (let index = 0; index < queue.length; index++) {
    const name = queue[index]
    if (name === undefined || visited.has(name)) continue
    visited.add(name)
    const entry = packages.get(name)
    if (entry === undefined) continue
    for (const section of CLOSURE_SECTIONS) {
      const deps = entry.manifest[section]
      if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) continue
      for (const dep of Object.keys(deps).sort()) {
        if (packages.has(dep) && !visited.has(dep)) queue.push(dep)
      }
    }
  }
  return [...visited]
    .sort()
    .map(name => packages.get(name)!)
    .filter(entry => entry.manifest.private === true && entry.manifest.name !== DESKTOP_HOST_PACKAGE)
    .map(entry => entry.directory)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, concurrency: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.out === undefined) throw new Error('desktop local pack: --out must name the package staging directory')
  const concurrency = parsePackConcurrency(values.concurrency)
  const root = process.cwd()
  const environment = resolveClientBuildEnvironment(repositoryClientBuildEnvironment(root), 'local')
  readClientBuildRecord(root, environment)
  const destination = resolve(root, values.out)
  const packed = await packFamilyMembers(root, releaseFamily('dsh'), destination, concurrency)
  const privateDirectories = privateDesktopClosureDirectories(root)
  for (let index = 0; index < privateDirectories.length; index += concurrency) {
    await Promise.all(privateDirectories.slice(index, index + concurrency).map(directory => {
      const invocation = pnpmInvocation(['--dir', directory, 'pack', '--pack-destination', destination])
      return runConcurrent(invocation.command, invocation.args)
    }))
  }
  console.log(`desktop local pack: ${String(packed.length + privateDirectories.length)} tarball(s) in ${destination}`)
}

await main()
