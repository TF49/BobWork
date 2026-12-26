/** The shipped Web composition asks for Chinese replies in every Agent preset and in title requests. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bundlePatchPaths, composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

const INSTRUCTION = '使用中文回答。'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dsh: { bundle: { patch: string[] } } }
const patches = bundlePatchPaths(root, manifest.dsh.bundle).flatMap(file => loadOverlayPatches('reply language', file))

it('ends the deployment persona and title instructions with the reply language', () => {
  expect(patches.find(patch => patch.id === 'system-prompt')?.config).toMatchObject({ personaSuffix: INSTRUCTION })
  expect(patches.find(patch => patch.id === 'session-title-llm')?.config).toMatchObject({ languageInstruction: INSTRUCTION })
})

it('restates the reply language in the persona of every shipped preset', () => {
  const presets = composeEntries([patches.filter(patch => patch.insert !== undefined)])
    .filter(row => row.name === '@deepseek-ai/dsh-agent-preset')
    .map(row => row.config as { id: string; plugins: { id: string; config?: { prefix: string; suffix?: string; complete?: boolean } }[] })
  expect(presets.map(preset => preset.id).toSorted()).toEqual(['chat', 'cordis', 'minimal', 'ptc', 'standard'])
  for (const preset of presets) {
    const persona = preset.plugins.find(row => row.id === 'persona')?.config
    // A complete persona suppresses the suffix, so its own prefix carries the instruction.
    const text = persona?.complete === true ? persona.prefix : persona?.suffix
    expect(text?.trimEnd().endsWith(INSTRUCTION), preset.id).toBe(true)
  }
})
