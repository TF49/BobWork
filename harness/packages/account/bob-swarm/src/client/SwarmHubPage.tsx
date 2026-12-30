/**
 * Swarm Hub main page: active rooms overview with Needs You / Working badges,
 * builtin & custom template library, and shared visual template/room editor.
 * Always surfaces errors even when the editor is closed and guards async template/model loads against races.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  BobSwarmProjection,
  ExportTemplateSkillResult,
  SwarmIsolationMode,
  SwarmMode,
  SwarmRoleSpec,
  SwarmTemplate,
} from '../types.ts'
import type { NS } from './locales.ts'
import { SwarmTemplateEditor, validateSwarmDraft, type SwarmEditorMode, type SwarmModelOption } from './SwarmTemplateEditor.tsx'
import css from './SwarmHubPage.module.css'

/** Room creation input submitted from the Hub form. */
export interface CreateRoomFormInput {
  readonly templateId?: string
  readonly workspaceId?: WorkspaceId
  readonly title: string
  readonly mode: SwarmMode
  readonly isolation?: SwarmIsolationMode
  readonly maxFixRounds: number
  readonly maxConcurrency: number
  readonly leadPrompt: string
  readonly roles: readonly SwarmRoleSpec[]
}

/** Operations and observables injected into the Swarm Hub page. */
export interface SwarmHubPageInjected {
  readonly listTemplates: () => Promise<SwarmTemplate[]>
  readonly saveTemplate: (template: SwarmTemplate) => Promise<{ ok: true; value: SwarmTemplate } | { ok: false; message: string }>
  readonly deleteTemplate: (id: string) => Promise<{ ok: true } | { ok: false; message: string }>
  readonly exportTemplateSkill: (id: string) => Promise<{ ok: true; value: ExportTemplateSkillResult } | { ok: false; message: string }>
  readonly importTemplateJson: (rawJson: string) => Promise<{ ok: true; value: SwarmTemplate } | { ok: false; message: string }>
  readonly listModels: () => Promise<readonly SwarmModelOption[]>
  readonly createRoom: (input: CreateRoomFormInput) => Promise<{ ok: true; sessionId: SessionId } | { ok: false; message: string }>
  readonly openRoom: (sessionId: SessionId) => void
  readonly sessionsList: HostObservable<SessionListState>
  readonly sessionStatus: HostObservable<SessionStatusSnapshot>
  readonly workspacesList: () => HostObservable<WorkspaceSnapshot> | undefined
}

export type SwarmHubPageProps =
  PropsRuntime<'main'>
  & InjectFace<SwarmHubPageInjected>
  & PropsLocale<typeof NS>

type Translate = SwarmHubPageProps['t']

function useObservable<T>(source: HostObservable<T>): T {
  return useSyncExternalStore(
    listener => source.subscribe(listener),
    () => source.getSnapshot(),
    () => source.getSnapshot(),
  )
}

function makeBlankTemplate(t: Translate): SwarmTemplate {
  return {
    id: `custom-${String(Date.now())}`,
    name: t('template.defaultName'),
    description: t('template.defaultDesc'),
    category: 'custom',
    mode: 'coordinator',
    maxFixRounds: 1,
    maxConcurrency: 4,
    leadPrompt: t('template.defaultLeadPrompt'),
    builtin: false,
    roles: [
      {
        slug: 'planner',
        displayName: t('template.defaultPlannerName'),
        color: '#2563eb',
        roleSummary: t('template.defaultPlannerSummary'),
        systemPrompt: t('template.defaultPlannerPrompt'),
        writeAccess: 'read-only',
      },
      {
        slug: 'executor',
        displayName: t('template.defaultExecutorName'),
        color: '#10b981',
        roleSummary: t('template.defaultExecutorSummary'),
        systemPrompt: t('template.defaultExecutorPrompt'),
        writeAccess: 'inherit',
      },
    ],
  }
}

interface ActiveRoomCardProps {
  readonly sessionId: SessionId
  readonly room: BobSwarmProjection
  readonly needsYou: number
  readonly working: number
  readonly t: Translate
  readonly onOpen: (sessionId: SessionId) => void
}

function ActiveRoomCard({ sessionId, room, needsYou, working, t, onOpen }: ActiveRoomCardProps): ReactNode {
  const handleClick = useCallback(() => {
    onOpen(sessionId)
  }, [onOpen, sessionId])

  return (
    <button type="button" className={css.roomCard} onClick={handleClick}>
      <div className={css.roomHeader}>
        <span className={css.roomTitle}>{room.title}</span>
        <span className={css.badge}>{t(`mode.${room.mode}`)}</span>
      </div>
      <div className={css.roleChips}>
        {room.members.map(member => (
          <span key={member.slug} className={css.roleChip}>
            <span className={css.dot} style={{ background: member.color }} />
            <span>{member.displayName}</span>
          </span>
        ))}
      </div>
      <div className={css.badges}>
        {needsYou > 0 && (
          <span className={`${css.badge} ${css.badgeNeedsYou}`}>
            {t('badge.needsYou', { count: needsYou })}
          </span>
        )}
        {working > 0 && (
          <span className={`${css.badge} ${css.badgeWorking}`}>
            {t('badge.working', { count: working })}
          </span>
        )}
        <span className={css.badge}>{t(`section.wave.${room.wave.status}`)}</span>
      </div>
    </button>
  )
}

interface TemplateCardProps {
  readonly template: SwarmTemplate
  readonly t: Translate
  readonly onUse: (template: SwarmTemplate) => void
  readonly onCopy: (template: SwarmTemplate) => void
  readonly onExport: (id: string) => void
  readonly onEdit: (template: SwarmTemplate) => void
  readonly onDelete: (id: string) => void
}

function TemplateCard({ template, t, onUse, onCopy, onExport, onEdit, onDelete }: TemplateCardProps): ReactNode {
  const handleUse = useCallback(() => { onUse(template) }, [onUse, template])
  const handleCopy = useCallback(() => { onCopy(template) }, [onCopy, template])
  const handleExport = useCallback(() => { onExport(template.id) }, [onExport, template.id])
  const handleEdit = useCallback(() => { onEdit(template) }, [onEdit, template])
  const handleDelete = useCallback(() => { onDelete(template.id) }, [onDelete, template.id])
  const isCustom = template.builtin !== true

  return (
    <article className={css.templateCard}>
      <div className={css.templateTop}>
        <h3 className={css.templateName}>{template.name}</h3>
        <div className={css.badges}>
          <span className={css.badge}>{t(isCustom ? 'template.custom' : 'template.builtin')}</span>
          <span className={css.badge}>{t(`mode.${template.mode}`)}</span>
          {template.isolation === 'worktree' && (
            <span className={css.badge}>{t('isolation.worktree')}</span>
          )}
        </div>
      </div>
      <p className={css.templateDesc}>{template.description}</p>
      <div className={css.roleChips}>
        {template.roles.map(role => (
          <span key={role.slug} className={css.roleChip}>
            <span className={css.dot} style={{ background: role.color }} />
            <span>{role.displayName}</span>
          </span>
        ))}
      </div>
      <div className={css.actions}>
        <Button size="sm" variant="outline" onClick={handleUse}>
          {t('create.open')}
        </Button>
        <Button size="sm" variant="outline" onClick={handleCopy}>
          {t('template.copy')}
        </Button>
        <Button size="sm" variant="outline" onClick={handleExport}>
          {t('template.exportSkill')}
        </Button>
        {isCustom && (
          <>
            <Button size="sm" variant="outline" onClick={handleEdit}>
              {t('template.edit')}
            </Button>
            <Button size="sm" variant="outline" onClick={handleDelete}>
              {t('template.delete')}
            </Button>
          </>
        )}
      </div>
    </article>
  )
}

/** Main sidebar page for browsing active Swarm rooms and managing builtin/custom templates. */
export function SwarmHubPage(
  props: Pick<SwarmHubPageProps, keyof SwarmHubPageInjected | 't'>,
): ReactNode {
  const {
    listTemplates,
    saveTemplate,
    deleteTemplate,
    exportTemplateSkill,
    importTemplateJson,
    listModels,
    createRoom,
    openRoom,
    sessionsList,
    sessionStatus,
    workspacesList,
    t,
  } = props
  const list = useObservable(sessionsList)
  const statuses = useObservable(sessionStatus)
  const workspaceObservable = workspacesList()
  const [workspaces, setWorkspaces] = useState<readonly { workspaceId: WorkspaceId; title: string; path: string }[]>([])
  const [modelOptions, setModelOptions] = useState<readonly SwarmModelOption[]>([])

  useEffect(() => {
    if (workspaceObservable === undefined) return undefined
    const sync = (): void => {
      const snap = workspaceObservable.getSnapshot()
      setWorkspaces(snap.items.map(item => ({ workspaceId: item.workspaceId, title: item.title, path: item.path })))
    }
    sync()
    return workspaceObservable.subscribe(sync)
  }, [workspaceObservable])

  const [templates, setTemplates] = useState<SwarmTemplate[]>([])
  const [editorState, setEditorState] = useState<{ mode: SwarmEditorMode; template: SwarmTemplate; key: number } | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [importDraft, setImportDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const templateReqSeq = useRef(0)
  const operation = useRef(0)
  const editorKeySeq = useRef(0)
  const activeEditorKeyRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const reloadTemplates = useCallback(async (): Promise<void> => {
    const owner = operation.current
    const seq = templateReqSeq.current + 1
    templateReqSeq.current = seq
    try {
      const loaded = await listTemplates()
      if (mountedRef.current && templateReqSeq.current === seq) {
        setTemplates(loaded)
      }
    } catch (err: unknown) {
      if (mountedRef.current && operation.current === owner && templateReqSeq.current === seq) {
        setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
      }
    }
  }, [listTemplates, t])

  useEffect(() => {
    void reloadTemplates()
    let active = true
    void listModels()
      .then((models) => {
        if (active && mountedRef.current) setModelOptions(models)
      })
      .catch(() => {})
    return () => { active = false }
  }, [listModels, reloadTemplates])

  const activeRooms = useMemo(() => {
    const out: Array<{
      sessionId: SessionId
      room: BobSwarmProjection
      needsYou: number
      working: number
    }> = []
    for (const [id, entry] of Object.entries(list.projectionsBySession)) {
      const room = entry.values.bobSwarm
      if (!room?.isRoom) continue
      let needsYou = 0
      let working = 0
      for (const member of room.members) {
        if (member.sessionId === undefined) continue
        const info = statuses.get(member.sessionId)
        if (info?.pendingInteraction !== undefined) needsYou += 1
        else if (info?.running === true) working += 1
      }
      out.push({ sessionId: id as SessionId, room, needsYou, working })
    }
    return out.sort((a, b) => b.needsYou - a.needsYou || b.working - a.working)
  }, [list.projectionsBySession, statuses])

  const openEditor = useCallback((mode: SwarmEditorMode, template: SwarmTemplate): void => {
    operation.current++
    setBusy(false)
    setNotice(null)
    editorKeySeq.current += 1
    const nextKey = editorKeySeq.current
    activeEditorKeyRef.current = nextKey
    setError(null)
    setNotice(null)
    setEditorState({ mode, template, key: nextKey })
  }, [])

  const handleUseTemplate = useCallback((template: SwarmTemplate): void => {
    openEditor('create-room', template)
  }, [openEditor])

  const handleCopyTemplate = useCallback((template: SwarmTemplate): void => {
    openEditor('new-template', {
      ...template,
      id: `custom-${String(Date.now())}`,
      name: t('template.copySuffix', { name: template.name }),
      builtin: false,
    })
  }, [openEditor, t])

  const handleEditTemplate = useCallback((template: SwarmTemplate): void => {
    openEditor('edit-template', template)
  }, [openEditor])

  const handleNewTemplate = useCallback((): void => {
    openEditor('new-template', makeBlankTemplate(t))
  }, [openEditor, t])

  const handleCloseEditor = useCallback((): void => {
    operation.current++
    setBusy(false)
    setNotice(null)
    activeEditorKeyRef.current = null
    setEditorState(null)
    setError(null)
  }, [])

  const handleDeleteTemplate = useCallback((id: string): void => {
    const token = ++operation.current
    const current = (): boolean => mountedRef.current && token === operation.current
    void (async () => {
      setBusy(false)
      setError(null)
      setNotice(null)
      try {
        const res = await deleteTemplate(id)
        if (!current()) return
        if (!res.ok) {
          setError(t('create.error', { message: res.message }))
          return
        }
        setNotice(t('template.deleted'))
        await reloadTemplates()
      } catch (err: unknown) {
        if (current()) {
          setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
        }
      }
    })()
  }, [deleteTemplate, reloadTemplates, t])

  const handleExportTemplate = useCallback((id: string): void => {
    const token = ++operation.current
    const current = (): boolean => mountedRef.current && token === operation.current
    void (async () => {
      setBusy(false)
      setError(null)
      setNotice(null)
      try {
        const res = await exportTemplateSkill(id)
        if (!current()) return
        if (!res.ok) {
          setError(t('create.error', { message: res.message }))
          return
        }
        setNotice(t('template.exported', { dir: res.value.directory }))
      } catch (err: unknown) {
        if (current()) {
          setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
        }
      }
    })()
  }, [exportTemplateSkill, t])

  const handleToggleImport = useCallback((): void => {
    operation.current++
    setBusy(false)
    setNotice(null)
    setError(null)
    setShowImport(prev => !prev)
  }, [])

  const handleImportDraftChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>): void => {
    setImportDraft(e.target.value)
  }, [])

  const handleImportSubmit = useCallback((): void => {
    const raw = importDraft.trim()
    if (raw === '' || busy) return
    const token = ++operation.current
    const current = (): boolean => mountedRef.current && token === operation.current
    void (async () => {
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        const res = await importTemplateJson(raw)
        if (!current()) return
        if (!res.ok) {
          setError(t('create.error', { message: res.message }))
          return
        }
        setNotice(t('template.imported'))
        setImportDraft('')
        setShowImport(false)
        await reloadTemplates()
      } catch (err: unknown) {
        if (current()) {
          setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
        }
      } finally {
        if (current()) setBusy(false)
      }
    })()
  }, [busy, importDraft, importTemplateJson, reloadTemplates, t])

  const handleSubmitRoom = useCallback((draft: SwarmTemplate, workspaceId: string): void => {
    const validation = validateSwarmDraft(draft, true, t)
    if (validation !== null) {
      setError(validation)
      return
    }
    const submittedKey = activeEditorKeyRef.current
    const token = ++operation.current
    const current = (): boolean => mountedRef.current && token === operation.current
    void (async () => {
      setBusy(true)
      setError(null)
      try {
        const res = await createRoom({
          templateId: draft.id,
          ...workspaceId ? { workspaceId: workspaceId as WorkspaceId } : {},
          title: draft.name,
          mode: draft.mode,
          ...draft.isolation === undefined ? {} : { isolation: draft.isolation },
          maxFixRounds: draft.maxFixRounds,
          maxConcurrency: draft.maxConcurrency,
          leadPrompt: draft.leadPrompt,
          roles: draft.roles,
        })
        if (!current()) return
        if (!res.ok) {
          setError(t('create.error', { message: res.message }))
        } else if (activeEditorKeyRef.current === submittedKey) {
          activeEditorKeyRef.current = null
          setEditorState(null)
        }
      } catch (err: unknown) {
        if (current()) {
          setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
        }
      } finally {
        if (current()) setBusy(false)
      }
    })()
  }, [createRoom, t])

  const handleSaveTemplate = useCallback((draft: SwarmTemplate, saveAsNew: boolean): void => {
    const validation = validateSwarmDraft(draft, false, t)
    if (validation !== null) {
      setError(validation)
      return
    }
    const submittedKey = activeEditorKeyRef.current
    const token = ++operation.current
    const current = (): boolean => mountedRef.current && token === operation.current
    void (async () => {
      setBusy(true)
      setError(null)
      try {
        const target: SwarmTemplate = {
          ...draft,
          id: saveAsNew ? `custom-${String(Date.now())}` : draft.id,
          builtin: false,
        }
        const res = await saveTemplate(target)
        if (!current()) return
        if (!res.ok) {
          setError(t('create.error', { message: res.message }))
          return
        }
        setNotice(t('template.saved'))
        // Only close the editor if the user has not switched to editing a different template while saving.
        if (activeEditorKeyRef.current === submittedKey) {
          activeEditorKeyRef.current = null
          setEditorState(null)
        }
        await reloadTemplates()
      } catch (err: unknown) {
        if (current()) {
          setError(t('create.error', { message: err instanceof Error ? err.message : String(err) }))
        }
      } finally {
        if (current()) setBusy(false)
      }
    })()
  }, [reloadTemplates, saveTemplate, t])

  return (
    <div className={css.page}>
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading}>
            <h1>{t('title')}</h1>
            <p className={css.intro}>{t('intro')}</p>
          </header>

          {notice !== null && <p className={css.emptyNote}>{notice}</p>}
          {editorState === null && error !== null && <p className={css.error} role="alert">{error}</p>}
          {editorState !== null && (
            <SwarmTemplateEditor
              key={editorState.key}
              editorMode={editorState.mode}
              initialTemplate={editorState.template}
              workspaces={workspaces}
              modelOptions={modelOptions}
              busy={busy}
              error={error}
              t={t}
              onCancel={handleCloseEditor}
              onSubmitRoom={handleSubmitRoom}
              onSaveTemplate={handleSaveTemplate}
            />
          )}

          <section>
            <h2 className={css.sectionTitle}>{t('activeRooms')}</h2>
            {activeRooms.length === 0 ? (
              <p className={css.emptyNote}>{t('activeRooms.empty')}</p>
            ) : (
              <div className={css.roomGrid}>
                {activeRooms.map(({ sessionId, room, needsYou, working }) => (
                  <ActiveRoomCard
                    key={sessionId}
                    sessionId={sessionId}
                    room={room}
                    needsYou={needsYou}
                    working={working}
                    t={t}
                    onOpen={openRoom}
                  />
                ))}
              </div>
            )}
          </section>

          <section>
            <div className={css.editorHeader}>
              <h2 className={css.sectionTitle}>{t('templates')}</h2>
              <div className={css.actions}>
                <Button size="sm" variant="outline" onClick={handleToggleImport}>
                  {t('template.import')}
                </Button>
                <Button size="sm" variant="outline" onClick={handleNewTemplate}>
                  {t('template.new')}
                </Button>
              </div>
            </div>
            {showImport && (
              <div className={css.templateCard} style={{ marginBottom: 12 }}>
                <span className={css.templateDesc}>{t('template.importTitle')}</span>
                <textarea
                  rows={5}
                  value={importDraft}
                  placeholder={t('template.importPlaceholder')}
                  onChange={handleImportDraftChange}
                />
                <div className={css.actions}>
                  <Button size="sm" disabled={busy || importDraft.trim() === ''} onClick={handleImportSubmit}>
                    {t('template.importSubmit')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={handleToggleImport}>
                    {t('create.cancel')}
                  </Button>
                </div>
              </div>
            )}
            <div className={css.templateGrid}>
              {templates.map(template => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  t={t}
                  onUse={handleUseTemplate}
                  onCopy={handleCopyTemplate}
                  onExport={handleExportTemplate}
                  onEdit={handleEditTemplate}
                  onDelete={handleDeleteTemplate}
                />
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
