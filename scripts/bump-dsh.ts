import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { planShared } from '../harness/scripts/release/bump.ts'
import { releaseFamily } from '../harness/scripts/release/families.ts'

const { values, positionals } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
  },
  allowPositionals: true,
})

const targetVersion = positionals[0]
if (!targetVersion) {
  throw new Error('Usage: bump-dsh.ts <version> [--dry-run]')
}

const harnessRoot = process.cwd()
const family = releaseFamily('dsh')
const members = family.members(harnessRoot)
family.verifyVersions(members)

const { planned, version } = planShared(family, harnessRoot, members, targetVersion)
if (planned.length === 0) {
  console.log(`No harness manifests changed for ${version}`)
  process.exit(0)
}

for (const entry of planned) {
  console.log(`  ${entry.label}: ${entry.from} -> ${entry.to}`)
  if (!values['dry-run']) {
    const fullPath = join(harnessRoot, entry.manifestPath)
    const text = readFileSync(fullPath, 'utf8')
    const token = `"version": "${entry.from}"`
    if (!text.includes(token)) {
      throw new Error(`${entry.manifestPath}: cannot locate ${token}`)
    }
    writeFileSync(fullPath, text.replace(token, `"version": "${entry.to}"`))
  }
}
