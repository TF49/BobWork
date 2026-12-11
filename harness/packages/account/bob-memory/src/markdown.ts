/**
 * The memory file format: YAML front matter with the memory's fields, then the remembered text as Markdown.
 * Users may edit these files by hand, so reading validates every field.
 */

import { parse, stringify } from 'yaml'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BobMemoryId, BobMemoryRecord } from './types.ts'

/** Pattern of a memory id, which is also its file name without `.md`. */
export const MEMORY_ID_PATTERN = /^mem_[a-z0-9]{1,16}_[a-f0-9]{8}$/

/** Why a memory left the active set. */
export type BobMemoryArchiveReason = 'forgotten' | 'superseded'

/** Archive fields of a memory that no longer applies. */
export interface BobMemoryArchive {
  /** ISO 8601 time it was archived. */
  readonly at: string
  /** Why it was archived. */
  readonly reason: BobMemoryArchiveReason
  /** The memory that replaced it, for a superseded memory. */
  readonly supersededBy?: BobMemoryId
}

const frontMatterSchema = z.object({
  id: z.string().regex(MEMORY_ID_PATTERN),
  title: z.string().trim().min(1),
  kind: z.enum(['preference', 'convention', 'decision', 'fact']),
  keywords: z.array(z.union([z.string(), z.number()]).transform(String)).optional(),
  origin: z.enum(['agent', 'extracted', 'user']),
  created: z.iso.datetime({ offset: true }),
  updated: z.iso.datetime({ offset: true }),
  session: z.string().min(1).optional(),
  archived: z.iso.datetime({ offset: true }).optional(),
  archivedReason: z.enum(['forgotten', 'superseded']).optional(),
  supersededBy: z.string().regex(MEMORY_ID_PATTERN).optional(),
})

/** A memory file that could be read, with its archive fields when it has them. */
export interface ParsedMemoryFile {
  /** The memory. */
  readonly record: BobMemoryRecord
  /** Archive fields, absent for an active memory. */
  readonly archive?: BobMemoryArchive
}

/**
 * Render a memory file.
 * @param record - the memory.
 * @param archive - archive fields for a memory that no longer applies.
 * @returns the file text.
 */
export function renderMemoryFile(record: BobMemoryRecord, archive?: BobMemoryArchive): string {
  const fields: Record<string, unknown> = {
    id: record.id,
    title: record.title,
    kind: record.kind,
    keywords: [...record.keywords],
    origin: record.origin,
    created: record.createdAt,
    updated: record.updatedAt,
  }
  if (record.sessionId !== undefined) fields.session = record.sessionId
  if (archive !== undefined) {
    fields.archived = archive.at
    fields.archivedReason = archive.reason
    if (archive.supersededBy !== undefined) fields.supersededBy = archive.supersededBy
  }
  return `---\n${stringify(fields, { lineWidth: 0 })}---\n\n${record.content.trim()}\n`
}

/**
 * Read a memory file.
 * @param text - the file text.
 * @param fileId - the file name without `.md`, which must equal the id in the file.
 * @returns the memory, or a reason it cannot be read.
 */
export function parseMemoryFile(text: string, fileId: string): ParsedMemoryFile | { readonly error: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (match === null) return { error: 'the file does not start with YAML front matter between --- lines' }
  const [, front = '', body = ''] = match
  let data: unknown
  try {
    data = parse(front)
  } catch (error) {
    return { error: `the front matter is not valid YAML: ${String(error)}` }
  }
  const fields = frontMatterSchema.safeParse(data)
  if (!fields.success) return { error: `the front matter is invalid: ${z.prettifyError(fields.error)}` }
  const value = fields.data
  if (value.id !== fileId) return { error: `the id ${value.id} differs from the file name ${fileId}.md` }
  const content = body.trim()
  if (content.length === 0) return { error: 'the memory has no text after the front matter' }
  const record: BobMemoryRecord = {
    id: brandString<BobMemoryId>(value.id),
    title: value.title,
    content,
    kind: value.kind,
    keywords: value.keywords ?? [],
    origin: value.origin,
    createdAt: value.created,
    updatedAt: value.updated,
    ...value.session === undefined ? {} : { sessionId: value.session },
  }
  if (value.archived === undefined) return { record }
  return {
    record,
    archive: {
      at: value.archived,
      reason: value.archivedReason ?? 'forgotten',
      ...value.supersededBy === undefined ? {} : { supersededBy: brandString<BobMemoryId>(value.supersededBy) },
    },
  }
}
