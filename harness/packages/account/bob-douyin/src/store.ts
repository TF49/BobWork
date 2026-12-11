/**
 * The Douyin video library: one SQLite database (`douyin.sqlite` under the plugin's root, WAL, owner-only) holding the
 * works with their transcripts and analyses, the creators under monitoring, the processing queue and a log of
 * monitor runs, with two FTS5 tables for search: `works_tokens` (Chinese cut into two-character pieces) and
 * `works_pieces` (trigram), whose rankings are fused.
 */
import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import { ftsString, fuseRankings, indexText, queryTokens, substringWords } from '@deepseek-ai/dsh-util-fts-text'
import type { DouyinWork } from './resolve.ts'
import type {
  DouyinAnalysis, DouyinCreator, DouyinCreatorPatch, DouyinCreatorState, DouyinJob, DouyinSegment, DouyinSource,
  DouyinWorkDetail, DouyinWorkPage, DouyinWorkQuery, DouyinWorkRow, DouyinWorkStatus,
} from './types.ts'

/** Version of the database layout; a database of a higher version is refused. */
export const SCHEMA_VERSION = 1

type Row = Record<string, SQLOutputValue>

function text(row: Row, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' ? value : undefined
}

// The store never enables `readBigInts`, so integers read as numbers.
function number(row: Row, key: string): number | undefined {
  const value = row[key]
  return typeof value === 'number' ? value : undefined
}

// A NOT NULL column this store wrote; a value of another type, as in a damaged file, reads as `fallback`.
function textOr(row: Row, key: string, fallback: string): string {
  return text(row, key) ?? fallback
}

function numberOr(row: Row, key: string, fallback: number): number {
  return number(row, key) ?? fallback
}

function json<T>(row: Row, key: string, fallback: T): T {
  const value = text(row, key)
  if (value === undefined) return fallback
  try {
    return JSON.parse(value) as T
  } catch (_malformed) {
    // Written by this store; a malformed value reads as absent rather than failing the whole list.
    return fallback
  }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : { [key]: value } as { [P in K]?: V }
}

const STATUSES: readonly DouyinWorkStatus[] = ['queued', 'downloading', 'transcribing', 'analyzing', 'done', 'failed']
const STATES: readonly DouyinCreatorState[] = ['ok', 'login-required', 'verify-required', 'error']

function statusOf(row: Row): DouyinWorkStatus {
  const value = text(row, 'status')
  return STATUSES.find(status => status === value) ?? 'failed'
}

/** A video the library keeps on disk. */
export interface StoredVideo {
  readonly awemeId: string
  readonly path: string
  readonly bytes: number
}

/** How a work was added. */
export interface WorkOrigin {
  readonly source: DouyinSource
  /** Whether processing ends with an analysis; false only fetches the video and its transcript. Default true. */
  readonly analyze?: boolean
  readonly creatorId?: string
  readonly shareText?: string
  readonly shareUrl?: string
}

/** The SQLite library of one Bob Work home. */
export class DouyinStore {
  private constructor(private readonly db: DatabaseSync) {}

  /**
   * Open or create the library under `root`.
   * @param root - absolute directory of the plugin's data.
   * @returns the open store.
   * @throws {Error} for a database written by a newer version.
   */
  static async open(root: string): Promise<DouyinStore> {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const { DatabaseSync } = await import('node:sqlite')
    const path = join(root, 'douyin.sqlite')
    const db = new DatabaseSync(path)
    await chmod(path, 0o600)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const version = Number(text(db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() ?? {}, 'value') ?? '0')
    if (version > SCHEMA_VERSION) {
      db.close()
      throw new Error(`bob-douyin: ${path} is version ${String(version)}, newer than ${String(SCHEMA_VERSION)}; update Bob Work`)
    }
    if (version < 1) {
      db.exec(`
        BEGIN;
        CREATE TABLE creators (
          id TEXT PRIMARY KEY, url TEXT NOT NULL, sec_uid TEXT NOT NULL UNIQUE, nickname TEXT, avatar TEXT,
          interval_hours INTEGER NOT NULL, max_per_check INTEGER NOT NULL, enabled INTEGER NOT NULL,
          state TEXT NOT NULL, message TEXT, last_check_at INTEGER, next_check_at INTEGER, last_new_at INTEGER,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE works (
          aweme_id TEXT PRIMARY KEY, source TEXT NOT NULL, creator_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
          author TEXT NOT NULL, author_sec_uid TEXT, create_time INTEGER, duration_ms INTEGER, cover TEXT,
          hashtags TEXT NOT NULL, stats TEXT NOT NULL, share_text TEXT, share_url TEXT, canonical_url TEXT NOT NULL,
          media_json TEXT, video_path TEXT, video_bytes INTEGER, transcript TEXT, segments_json TEXT,
          status TEXT NOT NULL, error TEXT, added_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          wants_analysis INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX works_added ON works (added_at DESC);
        CREATE INDEX works_creator ON works (creator_id, create_time DESC);
        CREATE TABLE analyses (
          id INTEGER PRIMARY KEY AUTOINCREMENT, aweme_id TEXT NOT NULL REFERENCES works (aweme_id) ON DELETE CASCADE,
          model TEXT NOT NULL, prompt_version INTEGER NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE queue (
          aweme_id TEXT PRIMARY KEY REFERENCES works (aweme_id) ON DELETE CASCADE, priority INTEGER NOT NULL,
          attempts INTEGER NOT NULL, run_at INTEGER NOT NULL, error TEXT
        );
        CREATE TABLE monitor_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT, creator_id TEXT NOT NULL, started_at INTEGER NOT NULL, ms INTEGER NOT NULL,
          result TEXT NOT NULL, found INTEGER NOT NULL, queued INTEGER NOT NULL, message TEXT
        );
        CREATE VIRTUAL TABLE works_tokens USING fts5(aweme_id UNINDEXED, title, author, transcript, analysis, tags, tokenize = 'unicode61');
        CREATE VIRTUAL TABLE works_pieces USING fts5(aweme_id UNINDEXED, text, tokenize = 'trigram');
        INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', '1');
        COMMIT;
      `)
    }
    return new DouyinStore(db)
  }

  /** Close the database. */
  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params)
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params)
  }

  private run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...params).changes)
  }

  // `n` of an aggregate query, which answers exactly one row.
  private count(sql: string, ...params: SQLInputValue[]): number {
    return this.all(sql, ...params).reduce((sum, row) => sum + numberOr(row, 'n', 0), 0)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Works

  /**
   * Add a resolved work, or refresh the metadata and media of a known one without changing its state.
   * @param work - the resolved work.
   * @param origin - how it was found.
   * @param now - Unix milliseconds.
   * @returns whether the work is new to the library.
   */
  upsertWork(work: DouyinWork, origin: WorkOrigin, now: number): boolean {
    const media = JSON.stringify({ video: work.video, images: work.images, route: work.route, resolvedAt: work.resolvedAt })
    const known = this.get('SELECT aweme_id FROM works WHERE aweme_id = ?', work.awemeId) !== undefined
    if (known) {
      this.run(`UPDATE works SET title = ?, author = ?, author_sec_uid = ?, create_time = ?, duration_ms = ?, cover = ?, hashtags = ?,
        stats = ?, media_json = ?, updated_at = ?, creator_id = COALESCE(creator_id, ?) WHERE aweme_id = ?`,
      work.desc, work.author.nickname, work.author.secUid ?? null, work.createTime ?? null, work.durationMs ?? null, work.cover ?? null,
      JSON.stringify(work.hashtags), JSON.stringify(work.stats), media, now, origin.creatorId ?? null, work.awemeId)
      this.reindex(work.awemeId)
      return false
    }
    this.run(`INSERT INTO works (aweme_id, source, creator_id, kind, title, author, author_sec_uid, create_time, duration_ms, cover,
      hashtags, stats, share_text, share_url, canonical_url, media_json, status, added_at, updated_at, wants_analysis)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
    work.awemeId, origin.source, origin.creatorId ?? null, work.kind, work.desc, work.author.nickname, work.author.secUid ?? null,
    work.createTime ?? null, work.durationMs ?? null, work.cover ?? null, JSON.stringify(work.hashtags), JSON.stringify(work.stats),
    origin.shareText ?? null, origin.shareUrl ?? null, canonicalUrl(work.awemeId, work.kind), media, now, now,
    origin.analyze === false ? 0 : 1)
    this.reindex(work.awemeId)
    return true
  }

  /**
   * Whether processing a work ends with an analysis.
   * @param awemeId - the work.
   * @returns false for a work only fetched, and for an unknown one.
   */
  wantsAnalysis(awemeId: string): boolean {
    return this.get('SELECT wants_analysis FROM works WHERE aweme_id = ?', awemeId)?.['wants_analysis'] === 1
  }

  /**
   * Have processing a work end with an analysis from now on.
   * @param awemeId - the work.
   */
  wantAnalysis(awemeId: string): void {
    this.run('UPDATE works SET wants_analysis = 1 WHERE aweme_id = ?', awemeId)
  }

  /**
   * The ids among `ids` the library already holds.
   * @param ids - aweme ids.
   * @returns the known ones.
   */
  known(ids: readonly string[]): Set<string> {
    if (ids.length === 0) return new Set()
    const rows = this.all(`SELECT aweme_id FROM works WHERE aweme_id IN (${ids.map(() => '?').join(', ')})`, ...ids)
    return new Set(rows.map(row => textOr(row, 'aweme_id', '')))
  }

  /**
   * The media a work was last resolved with.
   * @param awemeId - the work.
   * @returns the video and image addresses and when they were resolved, or undefined.
   */
  media(awemeId: string): Pick<DouyinWork, 'video' | 'images' | 'resolvedAt'> | undefined {
    const row = this.get('SELECT media_json FROM works WHERE aweme_id = ?', awemeId)
    if (row === undefined) return undefined
    return json<Pick<DouyinWork, 'video' | 'images' | 'resolvedAt'> | undefined>(row, 'media_json', undefined)
  }

  /**
   * Set a work's status.
   * @param awemeId - the work.
   * @param status - the new status.
   * @param error - why it failed, for `failed`.
   * @param now - Unix milliseconds.
   */
  setStatus(awemeId: string, status: DouyinWorkStatus, error: string | undefined, now: number): void {
    this.run('UPDATE works SET status = ?, error = ?, updated_at = ? WHERE aweme_id = ?', status, error ?? null, now, awemeId)
  }

  /**
   * Record the downloaded video of a work, or that it is no longer kept.
   * @param awemeId - the work.
   * @param video - the file, or undefined once it was deleted.
   * @param now - Unix milliseconds.
   */
  setVideo(awemeId: string, video: { readonly path: string; readonly bytes: number } | undefined, now: number): void {
    this.run('UPDATE works SET video_path = ?, video_bytes = ?, updated_at = ? WHERE aweme_id = ?',
      video?.path ?? null, video?.bytes ?? null, now, awemeId)
  }

  /**
   * Record a work's transcript.
   * @param awemeId - the work.
   * @param segments - recognized stretches in order.
   * @param now - Unix milliseconds.
   */
  setTranscript(awemeId: string, segments: readonly DouyinSegment[], now: number): void {
    const transcript = segments.map(segment => segment.text).filter(part => part !== '').join('\n')
    this.run('UPDATE works SET transcript = ?, segments_json = ?, updated_at = ? WHERE aweme_id = ?',
      transcript, JSON.stringify(segments), now, awemeId)
    this.reindex(awemeId)
  }

  /**
   * Add an analysis of a work; the latest one is the work's analysis.
   * @param awemeId - the work.
   * @param analysis - the accepted analysis.
   * @param promptVersion - version of the analysis prompt.
   */
  addAnalysis(awemeId: string, analysis: DouyinAnalysis, promptVersion: number): void {
    this.run('INSERT INTO analyses (aweme_id, model, prompt_version, json, created_at) VALUES (?, ?, ?, ?, ?)',
      awemeId, analysis.model, promptVersion, JSON.stringify(analysis), analysis.createdAt)
    this.reindex(awemeId)
  }

  private analysisOf(awemeId: string): DouyinAnalysis | undefined {
    const row = this.get('SELECT json FROM analyses WHERE aweme_id = ? ORDER BY id DESC LIMIT 1', awemeId)
    return row === undefined ? undefined : json<DouyinAnalysis | undefined>(row, 'json', undefined)
  }

  private reindex(awemeId: string): void {
    const row = this.get('SELECT title, author, transcript, hashtags FROM works WHERE aweme_id = ?', awemeId)
    this.run('DELETE FROM works_tokens WHERE aweme_id = ?', awemeId)
    this.run('DELETE FROM works_pieces WHERE aweme_id = ?', awemeId)
    if (row === undefined) return
    const analysis = this.analysisOf(awemeId)
    const analysisText = analysis === undefined ? '' : [analysis.summary, analysis.hook.text, ...analysis.structure.map(part => `${part.part} ${part.text}`),
      ...analysis.quotes, analysis.emotion, analysis.audience, ...analysis.topics].join('\n')
    const tags = [...json<string[]>(row, 'hashtags', []), ...analysis?.tags ?? []].join(' ')
    const [title, author, transcript] = [textOr(row, 'title', ''), textOr(row, 'author', ''), text(row, 'transcript') ?? '']
    this.run('INSERT INTO works_tokens (aweme_id, title, author, transcript, analysis, tags) VALUES (?, ?, ?, ?, ?, ?)',
      awemeId, indexText(title), indexText(author), indexText(transcript), indexText(analysisText), indexText(tags))
    this.run('INSERT INTO works_pieces (aweme_id, text) VALUES (?, ?)', awemeId, [title, author, transcript, analysisText, tags].join('\n'))
  }

  private rowOf(row: Row): DouyinWorkRow {
    const awemeId = textOr(row, 'aweme_id', '')
    const kind = text(row, 'kind') === 'images' ? 'images' : 'video'
    const summary = this.analysisOf(awemeId)?.summary
    return {
      awemeId, source: text(row, 'source') === 'monitor' ? 'monitor' : 'link', kind,
      title: textOr(row, 'title', ''), author: textOr(row, 'author', ''), hashtags: json<string[]>(row, 'hashtags', []),
      status: statusOf(row), addedAt: numberOr(row, 'added_at', 0), updatedAt: numberOr(row, 'updated_at', 0),
      ...optional('creatorId', text(row, 'creator_id')), ...optional('createTime', number(row, 'create_time')),
      ...optional('durationMs', number(row, 'duration_ms')), ...optional('cover', text(row, 'cover')),
      ...optional('error', text(row, 'error')), ...optional('summary', summary),
    }
  }

  /**
   * List works: matches of a search, best first, or the newest; optionally of one creator or status.
   * @param query - search text, filters and page.
   * @returns the page and the total of matching works.
   */
  list(query: DouyinWorkQuery): DouyinWorkPage {
    const filters: string[] = []
    const params: SQLInputValue[] = []
    if (query.creatorId !== undefined) { filters.push('creator_id = ?'); params.push(query.creatorId) }
    if (query.status !== undefined) { filters.push('status = ?'); params.push(query.status) }
    const where = filters.length === 0 ? '' : `WHERE ${filters.join(' AND ')}`
    const words = query.text?.trim() ?? ''
    if (words === '') {
      const total = this.count(`SELECT COUNT(*) AS n FROM works ${where}`, ...params)
      const rows = this.all(`SELECT * FROM works ${where} ORDER BY added_at DESC LIMIT ? OFFSET ?`, ...params, query.limit, query.offset)
      return { status: 'listed', total, works: rows.map(row => this.rowOf(row)) }
    }
    const ids = this.search(words)
    const allowed = filters.length === 0 ? undefined
      : new Set(this.all(`SELECT aweme_id FROM works ${where}`, ...params).map(row => textOr(row, 'aweme_id', '')))
    const matching = allowed === undefined ? ids : ids.filter(id => allowed.has(id))
    const page = matching.slice(query.offset, query.offset + query.limit)
    const rows = page.map(id => this.get('SELECT * FROM works WHERE aweme_id = ?', id)).filter((row): row is Row => row !== undefined)
    return { status: 'listed', total: matching.length, works: rows.map(row => this.rowOf(row)) }
  }

  private search(words: string): string[] {
    const tokens = queryTokens(words)
    const byTokens = tokens.length === 0 ? [] : this.all(
      'SELECT aweme_id FROM works_tokens WHERE works_tokens MATCH ? ORDER BY bm25(works_tokens, 0, 4, 3, 1, 2, 3) LIMIT 200',
      tokens.map(ftsString).join(' OR '))
    const inside = substringWords(words)
    const byPieces = inside.length === 0 ? [] : this.all(
      'SELECT aweme_id FROM works_pieces WHERE works_pieces MATCH ? ORDER BY rank LIMIT 200', inside.map(ftsString).join(' OR '))
    return fuseRankings(byTokens.map(row => textOr(row, 'aweme_id', '')), byPieces.map(row => textOr(row, 'aweme_id', '')))
  }

  /**
   * Everything the library keeps about a work.
   * @param awemeId - the work.
   * @returns the work, or undefined.
   */
  detail(awemeId: string): DouyinWorkDetail | undefined {
    const row = this.get('SELECT * FROM works WHERE aweme_id = ?', awemeId)
    if (row === undefined) return undefined
    const media = json<{ video?: { urls?: string[] } } | undefined>(row, 'media_json', undefined)
    return {
      ...this.rowOf(row),
      canonicalUrl: textOr(row, 'canonical_url', canonicalUrl(awemeId, 'video')),
      stats: json(row, 'stats', {}),
      segments: json<DouyinSegment[]>(row, 'segments_json', []),
      ...optional('shareText', text(row, 'share_text')), ...optional('shareUrl', text(row, 'share_url')),
      ...optional('mediaUrl', media?.video?.urls?.[0]), ...optional('videoPath', text(row, 'video_path')),
      ...optional('transcript', text(row, 'transcript')), ...optional('analysis', this.analysisOf(awemeId)),
    }
  }

  /**
   * Remove a work with its analyses, queue job and index rows.
   * @param awemeId - the work.
   * @returns the video file it kept, to delete, or undefined; false when there was no such work.
   */
  remove(awemeId: string): StoredVideo | undefined | false {
    const row = this.get('SELECT video_path, video_bytes FROM works WHERE aweme_id = ?', awemeId)
    if (row === undefined) return false
    this.run('DELETE FROM works WHERE aweme_id = ?', awemeId)
    this.run('DELETE FROM works_tokens WHERE aweme_id = ?', awemeId)
    this.run('DELETE FROM works_pieces WHERE aweme_id = ?', awemeId)
    const path = text(row, 'video_path')
    return path === undefined ? undefined : { awemeId, path, bytes: numberOr(row, 'video_bytes', 0) }
  }

  /**
   * Kept videos, oldest work first, for eviction.
   * @returns the videos with their sizes.
   */
  videos(): StoredVideo[] {
    return this.all('SELECT aweme_id, video_path, video_bytes FROM works WHERE video_path IS NOT NULL ORDER BY added_at ASC')
      .map(row => ({ awemeId: textOr(row, 'aweme_id', ''), path: textOr(row, 'video_path', ''), bytes: numberOr(row, 'video_bytes', 0) }))
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Queue

  /**
   * Queue a work for processing, or move a queued one ahead.
   * @param awemeId - the work.
   * @param priority - higher runs first; links the user gave run before monitor finds.
   * @param now - Unix milliseconds it may run from.
   */
  enqueue(awemeId: string, priority: number, now: number): void {
    this.run(`INSERT INTO queue (aweme_id, priority, attempts, run_at) VALUES (?, ?, 0, ?)
      ON CONFLICT (aweme_id) DO UPDATE SET priority = MAX(priority, excluded.priority), run_at = MIN(run_at, excluded.run_at)`,
    awemeId, priority, now)
  }

  /**
   * The next job due at `now`.
   * @param now - Unix milliseconds.
   * @returns the job's work and the attempts made, or undefined.
   */
  nextJob(now: number): { readonly awemeId: string; readonly attempts: number } | undefined {
    const row = this.get('SELECT aweme_id, attempts FROM queue WHERE run_at <= ? ORDER BY priority DESC, run_at ASC LIMIT 1', now)
    return row === undefined ? undefined : { awemeId: textOr(row, 'aweme_id', ''), attempts: numberOr(row, 'attempts', 0) }
  }

  /**
   * When the earliest job is due.
   * @returns Unix milliseconds, or undefined for an empty queue.
   */
  nextRunAt(): number | undefined {
    const row = this.get('SELECT run_at FROM queue ORDER BY run_at ASC LIMIT 1')
    return row === undefined ? undefined : number(row, 'run_at')
  }

  /**
   * Put a failed job back for a later attempt.
   * @param awemeId - the work.
   * @param attempts - attempts made so far.
   * @param runAt - Unix milliseconds of the next attempt.
   * @param error - why the last attempt failed.
   */
  retryLater(awemeId: string, attempts: number, runAt: number, error: string): void {
    this.run('UPDATE queue SET attempts = ?, run_at = ?, error = ? WHERE aweme_id = ?', attempts, runAt, error, awemeId)
  }

  /**
   * Take a job off the queue.
   * @param awemeId - the work.
   */
  dequeue(awemeId: string): void {
    this.run('DELETE FROM queue WHERE aweme_id = ?', awemeId)
  }

  /**
   * Mark queued works whose step was interrupted, such as by a restart, as waiting again.
   * @param now - Unix milliseconds.
   */
  requeueInterrupted(now: number): void {
    this.run(`UPDATE works SET status = 'queued', updated_at = ? WHERE status IN ('downloading', 'transcribing', 'analyzing')
      AND aweme_id IN (SELECT aweme_id FROM queue)`, now)
    this.run(`UPDATE works SET status = 'failed', error = COALESCE(error, 'interrupted'), updated_at = ?
      WHERE status IN ('queued', 'downloading', 'transcribing', 'analyzing') AND aweme_id NOT IN (SELECT aweme_id FROM queue)`, now)
  }

  /**
   * The queue in run order.
   * @returns each job with its work's title and status.
   */
  jobs(): DouyinJob[] {
    return this.all(`SELECT q.aweme_id, q.attempts, q.run_at, q.error, w.title, w.status FROM queue q JOIN works w ON w.aweme_id = q.aweme_id
      ORDER BY q.priority DESC, q.run_at ASC`).map(row => ({
      awemeId: textOr(row, 'aweme_id', ''), title: textOr(row, 'title', ''), status: statusOf(row),
      attempts: numberOr(row, 'attempts', 0), runAt: numberOr(row, 'run_at', 0), ...optional('error', text(row, 'error')),
    }))
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Creators

  private creatorOf(row: Row): DouyinCreator {
    const id = textOr(row, 'id', '')
    const state = text(row, 'state')
    return {
      id, url: textOr(row, 'url', ''), secUid: textOr(row, 'sec_uid', ''),
      intervalHours: numberOr(row, 'interval_hours', 6), maxPerCheck: numberOr(row, 'max_per_check', 5),
      enabled: number(row, 'enabled') === 1, state: STATES.find(item => item === state) ?? 'error',
      works: this.count('SELECT COUNT(*) AS n FROM works WHERE creator_id = ?', id),
      ...optional('nickname', text(row, 'nickname')), ...optional('avatar', text(row, 'avatar')),
      ...optional('message', text(row, 'message')), ...optional('lastCheckAt', number(row, 'last_check_at')),
      ...optional('nextCheckAt', number(row, 'next_check_at')), ...optional('lastNewAt', number(row, 'last_new_at')),
    }
  }

  /**
   * Add a creator.
   * @param creator - id, page, sec_uid and settings.
   * @param now - Unix milliseconds; the first check is due then.
   * @returns the creator, or `exists` for a sec_uid already monitored.
   */
  addCreator(creator: Pick<DouyinCreator, 'id' | 'url' | 'secUid' | 'intervalHours' | 'maxPerCheck' | 'enabled'>, now: number): DouyinCreator | 'exists' {
    if (this.get('SELECT id FROM creators WHERE sec_uid = ?', creator.secUid) !== undefined) return 'exists'
    this.run(`INSERT INTO creators (id, url, sec_uid, interval_hours, max_per_check, enabled, state, next_check_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?)`, creator.id, creator.url, creator.secUid, creator.intervalHours, creator.maxPerCheck,
    creator.enabled ? 1 : 0, now, now)
    return this.creator(creator.id) as DouyinCreator
  }

  /**
   * One creator.
   * @param id - the creator id.
   * @returns the creator, or undefined.
   */
  creator(id: string): DouyinCreator | undefined {
    const row = this.get('SELECT * FROM creators WHERE id = ?', id)
    return row === undefined ? undefined : this.creatorOf(row)
  }

  /**
   * All creators, by name.
   * @returns the creators.
   */
  creators(): DouyinCreator[] {
    return this.all('SELECT * FROM creators ORDER BY COALESCE(nickname, url)').map(row => this.creatorOf(row))
  }

  /**
   * Change a creator's settings.
   * @param id - the creator id.
   * @param patch - the settings to change.
   * @returns the creator, or undefined.
   */
  updateCreator(id: string, patch: DouyinCreatorPatch): DouyinCreator | undefined {
    if (patch.intervalHours !== undefined) this.run('UPDATE creators SET interval_hours = ? WHERE id = ?', patch.intervalHours, id)
    if (patch.maxPerCheck !== undefined) this.run('UPDATE creators SET max_per_check = ? WHERE id = ?', patch.maxPerCheck, id)
    if (patch.enabled !== undefined) this.run('UPDATE creators SET enabled = ? WHERE id = ?', patch.enabled ? 1 : 0, id)
    return this.creator(id)
  }

  /**
   * Record a creator's profile as a check found it.
   * @param id - the creator id.
   * @param profile - nickname and avatar.
   */
  setProfile(id: string, profile: { readonly nickname?: string; readonly avatar?: string }): void {
    this.run('UPDATE creators SET nickname = COALESCE(?, nickname), avatar = COALESCE(?, avatar) WHERE id = ?',
      profile.nickname ?? null, profile.avatar ?? null, id)
  }

  /**
   * Record the outcome of a check.
   * @param id - the creator id.
   * @param outcome - the state, message, next check and whether new works were found.
   * @param now - Unix milliseconds.
   */
  checked(
    id: string,
    outcome: { readonly state: DouyinCreatorState; readonly message?: string; readonly nextCheckAt: number; readonly foundNew: boolean },
    now: number,
  ): void {
    this.run(`UPDATE creators SET state = ?, message = ?, last_check_at = ?, next_check_at = ?,
      last_new_at = CASE WHEN ? THEN ? ELSE last_new_at END WHERE id = ?`,
    outcome.state, outcome.message ?? null, now, outcome.nextCheckAt, outcome.foundNew ? 1 : 0, now, id)
  }

  /**
   * Move a creator's next check.
   * @param id - the creator id.
   * @param at - Unix milliseconds.
   */
  scheduleCreator(id: string, at: number): void {
    this.run('UPDATE creators SET next_check_at = ? WHERE id = ?', at, id)
  }

  /**
   * Remove a creator; its works stay in the library.
   * @param id - the creator id.
   * @returns whether it existed.
   */
  removeCreator(id: string): boolean {
    return this.run('DELETE FROM creators WHERE id = ?', id) > 0
  }

  /**
   * Log one monitor run.
   * @param run - the creator, start, duration, result and counts.
   */
  logRun(run: {
    readonly creatorId: string
    readonly startedAt: number
    readonly ms: number
    readonly result: string
    readonly found: number
    readonly queued: number
    readonly message?: string
  }): void {
    this.run('INSERT INTO monitor_runs (creator_id, started_at, ms, result, found, queued, message) VALUES (?, ?, ?, ?, ?, ?, ?)',
      run.creatorId, run.startedAt, run.ms, run.result, run.found, run.queued, run.message ?? null)
    this.run('DELETE FROM monitor_runs WHERE id NOT IN (SELECT id FROM monitor_runs ORDER BY id DESC LIMIT 1000)')
  }
}

/**
 * The page of a work on douyin.com.
 * @param awemeId - the work.
 * @param kind - a video or an image post.
 * @returns the address.
 */
export function canonicalUrl(awemeId: string, kind: 'video' | 'images'): string {
  return `https://www.douyin.com/${kind === 'images' ? 'note' : 'video'}/${awemeId}`
}
