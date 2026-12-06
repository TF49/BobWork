/**
 * Types shared by the Host memory store, the model tools, and the Web page.
 * @module @deepseek-ai/dsh-bob-memory/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may read or change memories; every other principal is refused. */
    'bobMemory/owner-only': {}
    /** The memory store refused the change; `reason` is its failure class. */
    'bobMemory/rejected': { readonly reason: 'MEMORY_INVALID' | 'MEMORY_SECRET' | 'MEMORY_FULL' | 'MEMORY_NOT_FOUND' }
  }
}

/** Identity of one memory, unique within its project and equal to its file name without `.md`. */
export type BobMemoryId = Branded<'BobMemoryId'>

/**
 * What a memory records: `preference` is how the user wants work done, `convention` a rule of the project,
 * `decision` a choice made and its reason, and `fact` a durable fact about the project or its environment.
 */
export type BobMemoryKind = 'preference' | 'convention' | 'decision' | 'fact'

/**
 * Who wrote a memory: `agent` through the `memory_save` tool, `extracted` by the background review of a
 * conversation, and `user` from the memory page.
 */
export type BobMemoryOrigin = 'agent' | 'extracted' | 'user'

/** One memory as its file stores it. */
export interface BobMemoryRecord {
  /** Identity, equal to the file name without `.md`. */
  readonly id: BobMemoryId
  /** One-line summary shown in the memory index. */
  readonly title: string
  /** The remembered text. */
  readonly content: string
  /** What the memory records. */
  readonly kind: BobMemoryKind
  /** Extra search words, such as synonyms or English and Chinese names of the same thing. */
  readonly keywords: readonly string[]
  /** Who wrote the memory. */
  readonly origin: BobMemoryOrigin
  /** ISO 8601 time the memory was first saved. */
  readonly createdAt: string
  /** ISO 8601 time of the latest change. */
  readonly updatedAt: string
  /** Session that wrote the latest version, when one did. */
  readonly sessionId?: string
}

/** The project a memory store serves: one directory, by its real path. */
export interface BobMemoryProject {
  /** Directory name of the project's store, derived from the path. */
  readonly key: string
  /** Real path of the project directory. */
  readonly path: string
}

/** The memories of one project, newest change first. */
export interface BobMemoryListing {
  /** The project the memories belong to. */
  readonly project: BobMemoryProject
  /** Active memories, newest change first. */
  readonly memories: readonly BobMemoryRecord[]
  /** Memory files of the project that could not be read, by file name. */
  readonly unreadable: readonly string[]
}

/** Fields of a new memory. */
export interface BobMemoryDraft {
  /** One-line summary. */
  readonly title: string
  /** The remembered text. */
  readonly content: string
  /** What the memory records. */
  readonly kind: BobMemoryKind
  /** Extra search words. */
  readonly keywords: readonly string[]
}

/** Fields of a memory the memory page may change. */
export interface BobMemoryEdit {
  /** New one-line summary. */
  readonly title: string
  /** New remembered text. */
  readonly content: string
}
