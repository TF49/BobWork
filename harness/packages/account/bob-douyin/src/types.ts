/**
 * Client-safe types of the `bobDouyin` Remote namespace: the Douyin video library, creators under monitoring, the
 * processing queue and the Douyin sign-in state.
 * @module @deepseek-ai/dsh-bob-douyin/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may use the Douyin library; every other principal is refused. */
    'bobDouyin/owner-only': {}
    /** An argument was malformed; the message names it. */
    'bobDouyin/invalid': {}
  }
}

/** How a work entered the library: found on a monitored creator's page, or from a link the user or the agent gave. */
export type DouyinSource = 'monitor' | 'link'

/**
 * Where a work stands:
 * - `queued`: waiting for the processing queue;
 * - `downloading`, `transcribing`, `analyzing`: the step running now;
 * - `done`: downloaded, transcribed and, unless it was only fetched, analyzed;
 * - `failed`: a step failed after its retries; `error` says why.
 */
export type DouyinWorkStatus = 'queued' | 'downloading' | 'transcribing' | 'analyzing' | 'done' | 'failed'

/** Counts Douyin showed for a work when it was resolved. */
export interface DouyinStats {
  readonly digg?: number
  readonly comment?: number
  readonly share?: number
  readonly collect?: number
  readonly play?: number
}

/** One work of the library as lists show it. */
export interface DouyinWorkRow {
  /** Douyin's aweme id. */
  readonly awemeId: string
  readonly source: DouyinSource
  /** Id of the monitored creator that found it. */
  readonly creatorId?: string
  readonly kind: 'video' | 'images'
  /** The caption. */
  readonly title: string
  readonly author: string
  /** Unix seconds Douyin published it. */
  readonly createTime?: number
  readonly durationMs?: number
  /** Cover image address as Douyin served it; it may expire. */
  readonly cover?: string
  readonly hashtags: readonly string[]
  readonly status: DouyinWorkStatus
  readonly error?: string
  /** One-sentence summary of the latest analysis. */
  readonly summary?: string
  /** Unix milliseconds the work was added. */
  readonly addedAt: number
  readonly updatedAt: number
}

/** A recognized stretch of the audio. */
export interface DouyinSegment {
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** One part of a video's structure. */
export interface DouyinStructurePart {
  /** Where the part starts, when the transcript places it. */
  readonly atMs?: number
  readonly part: string
  readonly text: string
}

/** The analysis of one work, as the model returned it and the schema accepted it. */
export interface DouyinAnalysis {
  readonly summary: string
  /** The opening hook and a score from 1 to 5. */
  readonly hook: { readonly text: string; readonly score: number }
  readonly structure: readonly DouyinStructurePart[]
  /** Memorable lines and phrasing worth reusing. */
  readonly quotes: readonly string[]
  readonly emotion: string
  readonly audience: string
  /** Topics a creator could make from it. */
  readonly topics: readonly string[]
  readonly tags: readonly string[]
  /** Provider and model that wrote it. */
  readonly model: string
  /** Unix milliseconds. */
  readonly createdAt: number
}

/** One work with everything the library keeps about it. */
export interface DouyinWorkDetail extends DouyinWorkRow {
  /** The share text the work was added from. */
  readonly shareText?: string
  /** The link of the share text. */
  readonly shareUrl?: string
  /** The work's page on douyin.com. */
  readonly canonicalUrl: string
  readonly stats: DouyinStats
  /** The video address the download used; it expires minutes after it was resolved. */
  readonly mediaUrl?: string
  /** Absolute path of the downloaded video, while it is kept. */
  readonly videoPath?: string
  readonly transcript?: string
  readonly segments: readonly DouyinSegment[]
  readonly analysis?: DouyinAnalysis
}

/**
 * A creator's monitoring state:
 * - `ok`: the last check worked;
 * - `login-required`: Douyin is not signed in, so checks wait for the user to sign in;
 * - `verify-required`: Douyin showed a verification; the creator waits until `nextCheckAt`;
 * - `error`: the last check failed; `message` says why.
 */
export type DouyinCreatorState = 'ok' | 'login-required' | 'verify-required' | 'error'

/** A creator under monitoring. */
export interface DouyinCreator {
  readonly id: string
  /** Their page on douyin.com. */
  readonly url: string
  readonly secUid: string
  readonly nickname?: string
  readonly avatar?: string
  readonly intervalHours: number
  /** Most new works one check queues. */
  readonly maxPerCheck: number
  readonly enabled: boolean
  readonly state: DouyinCreatorState
  readonly message?: string
  readonly lastCheckAt?: number
  readonly nextCheckAt?: number
  /** Unix milliseconds a check last found a new work. */
  readonly lastNewAt?: number
  readonly works: number
}

/** What a creator's settings may change. */
export interface DouyinCreatorPatch {
  readonly intervalHours?: number
  readonly maxPerCheck?: number
  readonly enabled?: boolean
}

/** Whether Bob Work's Douyin browser profile is signed in. */
export type DouyinLogin =
  | { readonly status: 'signed-in'; readonly expiresAt?: number }
  | { readonly status: 'signed-out' }
  /** This Bob Work has no built-in browser, as in the Web app. */
  | { readonly status: 'unavailable' }

/** One job of the processing queue. */
export interface DouyinJob {
  readonly awemeId: string
  readonly title: string
  readonly status: DouyinWorkStatus
  readonly attempts: number
  /** Unix milliseconds the job runs next. */
  readonly runAt: number
  readonly error?: string
}

/** A page of the library. */
export interface DouyinWorkPage {
  readonly status: 'listed'
  readonly total: number
  readonly works: readonly DouyinWorkRow[]
}

/** What a list of the library asks for. */
export interface DouyinWorkQuery {
  /** Words to search titles, authors, transcripts and analyses for; empty lists the newest. */
  readonly text?: string
  readonly creatorId?: string
  readonly status?: DouyinWorkStatus
  readonly limit: number
  readonly offset: number
}

/**
 * Why an operation did nothing:
 * - `not-found`: no work or creator of the id;
 * - `invalid`: the input is not a Douyin link or creator page, with the reason;
 * - `unavailable`: the built-in browser this needs is missing;
 * - `exists`: the creator is already monitored.
 */
export type DouyinFailure =
  | { readonly status: 'not-found' | 'unavailable' | 'exists' }
  | { readonly status: 'invalid'; readonly message: string }

/** What the Douyin page follows: the sign-in, the creators and the queue, with a revision that changes whenever the library does. */
export interface DouyinOverview {
  /** Increases on every change of the library, so a list of works knows to read again. */
  readonly revision: number
  readonly login: DouyinLogin
  readonly creators: readonly DouyinCreator[]
  readonly jobs: readonly DouyinJob[]
  /** Bytes of the videos kept, and the most kept before the oldest are deleted. */
  readonly media: { readonly bytes: number; readonly maxBytes: number }
  /** The creator settings the service accepts, and whether a video can be shown in the file manager here. */
  readonly choices: DouyinChoices
}

/** The creator settings the service accepts, and whether `reveal` works on this computer. */
export interface DouyinChoices {
  /** Hours between checks a creator may use. */
  readonly intervals: readonly number[]
  /** Hours between checks of a creator added without a choice. */
  readonly defaultIntervalHours: number
  /** Most new works one check queues for a creator added without a choice. */
  readonly defaultMaxPerCheck: number
  /** Highest number of new works one check may queue. */
  readonly maxPerCheckLimit: number
  /** Whether `reveal` can show a video in the file manager. */
  readonly reveal: boolean
}
