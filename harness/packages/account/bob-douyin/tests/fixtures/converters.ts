/** Stand-ins for macOS `afconvert` / `avconvert`: POSIX shell scripts that run a Node program with their arguments. */
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wavOf } from '../../src/media.ts'
import { tone } from './works.ts'

/**
 * Write a stand-in converter. The program sees the converter's arguments as `args`; `node:fs`'s `writeFileSync` is
 * imported.
 * @param dir - directory the script and its program are written to.
 * @param name - the script's file name.
 * @param program - JavaScript run with the arguments.
 * @returns the script's absolute path.
 */
export async function writeConverter(dir: string, name: string, program: string): Promise<string> {
  const js = join(dir, `${name}.mjs`)
  await writeFile(js, `import { writeFileSync } from 'node:fs'\nconst args = process.argv.slice(2)\n${program}\n`)
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`)
  await chmod(path, 0o755)
  return path
}

/**
 * A program that writes 16 kHz mono WAV audio of a tone to its last argument.
 * @param seconds - length of the audio.
 * @returns the JavaScript program.
 */
export function writesWav(seconds: number): string {
  const wav = Buffer.from(wavOf(tone(seconds, 16_000), 16_000)).toString('base64')
  return `writeFileSync(args.at(-1), Buffer.from('${wav}', 'base64'))`
}
