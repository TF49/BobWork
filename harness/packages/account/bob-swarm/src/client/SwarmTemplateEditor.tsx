/**
 * Visual editor shared by "Create Room from Template" and "Create / Edit Custom Template".
 * Uses stable internal row keys so editing a role's slug never steals focus, aligns all
 * select ranges with the Host Schema, and validates inputs before submitting.
 */
import { useCallback, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SwarmIsolationMode,
  SwarmMode,
  SwarmModelRoute,
  SwarmRoleSpec,
  SwarmTemplate,
  SwarmTemplateCategory,
  SwarmWriteAccess,
} from '../types.ts'
import type { NS } from './locales.ts'
import css from './SwarmTemplateEditor.module.css'

/** One selectable model route option exposed by the Host model catalog. */
export interface SwarmModelOption {
  readonly provider: string
  readonly model: string
  readonly label: string
}

/** Editor presentation mode. */
export type SwarmEditorMode = 'create-room' | 'new-template' | 'edit-template'

/** Draft values managed by the editor. */
export interface SwarmEditorProps {
  readonly editorMode: SwarmEditorMode
  readonly initialTemplate: SwarmTemplate
  readonly workspaces: readonly { readonly workspaceId: string; readonly title: string; readonly path: string }[]
  readonly modelOptions: readonly SwarmModelOption[]
  readonly busy: boolean
  readonly error: string | null
  readonly t: TranslateNS<typeof NS>
  readonly onCancel: () => void
  readonly onSubmitRoom?: (draft: SwarmTemplate, workspaceId: string) => void
  readonly onSaveTemplate: (draft: SwarmTemplate, saveAsNew: boolean) => void
}

type T = TranslateNS<typeof NS>

const ROLE_COLORS = ['#f97316', '#8b5cf6', '#10b981', '#2563eb', '#06b6d4', '#ec4899', '#eab308', '#ef4444']
const QUICK_SKILLS = ['wenan', 'image-generation', 'bob-code-review', 'bob-weekly-report'] as const
import { COLOR_PATTERN, RESERVED_SLUGS, SLUG_PATTERN } from '../validation.ts'
const FIX_ROUND_OPTIONS = [0, 1, 2, 3, 4, 5] as const
const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 12, 16] as const

interface EditableRole extends SwarmRoleSpec {
  readonly rowKey: string
}

function encodeRoute(route: SwarmModelRoute | undefined): string {
  return route === undefined ? '' : `${route.provider}\u0000${route.model}`
}

function decodeRoute(value: string): SwarmModelRoute | undefined {
  if (value === '') return undefined
  const sep = value.indexOf('\u0000')
  if (sep <= 0) return undefined
  const provider = value.slice(0, sep)
  const model = value.slice(sep + 1)
  return provider && model ? { provider, model } : undefined
}

interface SkillChipButtonProps {
  readonly skill: string
  readonly onPick: (skill: string) => void
}

function SkillChipButton({ skill, onPick }: SkillChipButtonProps): ReactNode {
  const handleClick = useCallback(() => {
    onPick(skill)
  }, [onPick, skill])
  return (
    <button type="button" className={css.skillChip} onClick={handleClick}>
      +{skill}
    </button>
  )
}

type RolePatch = {
  slug?: string
  displayName?: string
  color?: string
  roleSummary?: string
  systemPrompt?: string
  writeAccess?: SwarmWriteAccess
  modelRoute?: SwarmModelRoute | undefined
  skills?: readonly string[] | undefined
}

interface RoleCardEditorProps {
  readonly rowKey: string
  readonly role: EditableRole
  readonly modelOptions: readonly SwarmModelOption[]
  readonly t: T
  readonly onUpdate: (rowKey: string, patch: RolePatch) => void
  readonly onRemove: (rowKey: string) => void
}

function RoleCardEditor({ rowKey, role, modelOptions, t, onUpdate, onRemove }: RoleCardEditorProps): ReactNode {
  // Keep raw slug while typing so React never remounts or jumps the cursor mid-edit.
  const onSlugChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    onUpdate(rowKey, { slug: e.target.value })
  }, [onUpdate, rowKey])

  const onNameChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    onUpdate(rowKey, { displayName: e.target.value })
  }, [onUpdate, rowKey])

  const onSummaryChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    onUpdate(rowKey, { roleSummary: e.target.value })
  }, [onUpdate, rowKey])

  const onModelChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    const modelRoute = decodeRoute(e.target.value)
    if (modelRoute === undefined) {
      onUpdate(rowKey, { modelRoute: undefined })
    } else {
      onUpdate(rowKey, { modelRoute })
    }
  }, [onUpdate, rowKey])

  const onAccessChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    onUpdate(rowKey, { writeAccess: e.target.value as SwarmWriteAccess })
  }, [onUpdate, rowKey])

  const onSkillsChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.value.split(/[,，]/u).map(s => s.trim()).filter(Boolean)
    onUpdate(rowKey, { skills: list.length > 0 ? list : undefined })
  }, [onUpdate, rowKey])

  const onAddQuickSkill = useCallback((skill: string) => {
    const current = role.skills ?? []
    if (current.includes(skill)) return
    onUpdate(rowKey, { skills: [...current, skill] })
  }, [onUpdate, role.skills, rowKey])

  const onPromptChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    onUpdate(rowKey, { systemPrompt: e.target.value })
  }, [onUpdate, rowKey])

  const onRemoveClick = useCallback(() => {
    onRemove(rowKey)
  }, [onRemove, rowKey])

  const routeValue = encodeRoute(role.modelRoute)

  return (
    <div className={css.roleCard}>
      <div className={css.roleTopRow}>
        <Input aria-label={t('create.roleSlug')} value={role.slug} onChange={onSlugChange} />
        <Input aria-label={t('create.roleName')} value={role.displayName} onChange={onNameChange} />
        <Input aria-label={t('create.roleSummary')} value={role.roleSummary} onChange={onSummaryChange} />
        <Button size="sm" variant="outline" onClick={onRemoveClick}>
          {t('create.removeRole')}
        </Button>
      </div>
      <div className={css.roleMetaRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.roleModel')}</span>
          <select className={css.select} value={routeValue} onChange={onModelChange}>
            <option value="">{t('create.roleModelInherit')}</option>
            {modelOptions.map(opt => (
              <option key={`${opt.provider}:${opt.model}`} value={`${opt.provider}\u0000${opt.model}`}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.roleAccess')}</span>
          <select className={css.select} value={role.writeAccess} onChange={onAccessChange}>
            <option value="inherit">{t('access.inherit')}</option>
            <option value="read-only">{t('access.readOnly')}</option>
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.roleSkills')}</span>
          <Input
            value={(role.skills ?? []).join(', ')}
            placeholder={t('create.skillsExample')}
            onChange={onSkillsChange}
          />
          <div className={css.skillHints}>
            {QUICK_SKILLS.map(skill => (
              <SkillChipButton key={skill} skill={skill} onPick={onAddQuickSkill} />
            ))}
          </div>
        </label>
      </div>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('create.rolePrompt')}</span>
        <textarea className={css.textarea} value={role.systemPrompt} onChange={onPromptChange} />
      </label>
    </div>
  )
}

/** Validate a draft template/room form before calling Host RPCs (preventing empty Sessions on error). */
export function validateSwarmDraft(
  draft: SwarmTemplate,
  isRoom: boolean,
  t: T,
): string | null {
  const maxNameLen = isRoom ? 80 : 64
  if (draft.name.trim() === '' || draft.name.trim().length > maxNameLen) {
    return t(isRoom ? 'create.validationRoomName' : 'create.validationName')
  }
  if (draft.roles.length === 0) {
    return t('create.emptyRoles')
  }
  if (draft.roles.length > 12) {
    return t('create.validationMaxRoles')
  }
  if (!isRoom && draft.description.length > 400) {
    return t('create.validationDesc')
  }
  if (draft.leadPrompt.length > 4000) {
    return t('create.validationLeadPrompt')
  }
  if (
    !Number.isInteger(draft.maxFixRounds) || draft.maxFixRounds < 0 || draft.maxFixRounds > 5
    || !Number.isInteger(draft.maxConcurrency) || draft.maxConcurrency < 1 || draft.maxConcurrency > 16
  ) {
    return t('create.validationLimits')
  }
  const seen = new Set<string>()
  for (const role of draft.roles) {
    const slug = role.slug
    if (!COLOR_PATTERN.test(role.color)) return t('create.validationColor', { slug })
    if (RESERVED_SLUGS.has(slug)) {
      return t('create.validationReserved', { slug })
    }
    if (!SLUG_PATTERN.test(slug)) {
      return t('create.validationSlug', { slug: role.slug })
    }
    if (seen.has(slug)) {
      return t('create.validationDuplicate', { slug })
    }
    seen.add(slug)
    const displayLen = role.displayName.trim().length
    if (displayLen === 0 || displayLen > 40) {
      return t('create.validationDisplayName', { slug })
    }
    if (role.roleSummary.length > 400) {
      return t('create.validationRoleSummary', { slug })
    }
    if (role.systemPrompt.length > 4000) {
      return t('create.validationRolePrompt', { slug })
    }
    if (role.skills !== undefined) {
      if (role.skills.length > 16 || role.skills.some(s => s.trim().length === 0 || s.trim().length > 64)) {
        return t('create.validationSkills', { slug })
      }
    }
    if (role.modelRoute !== undefined) {
      const pLen = role.modelRoute.provider.trim().length
      const mLen = role.modelRoute.model.trim().length
      const effort = role.modelRoute.reasoningEffort?.trim()
      if (effort !== undefined && (!effort || effort.length > 64)) return t('create.validationModel', { slug })
      if (pLen === 0 || pLen > 128 || mLen === 0 || mLen > 128) {
        return t('create.validationModel', { slug })
      }
    }
  }
  return null
}

/** Shared editor for creating a Swarm room or managing custom Swarm templates. */
export function SwarmTemplateEditor(props: SwarmEditorProps): ReactNode {
  const { editorMode, initialTemplate, workspaces, modelOptions, busy, error, t, onCancel, onSubmitRoom, onSaveTemplate } = props
  const keySeq = useRef(0)
  const makeRowKey = (): string => {
    keySeq.current += 1
    return `role-row-${String(keySeq.current)}`
  }

  const [name, setName] = useState(initialTemplate.name)
  const [description, setDescription] = useState(initialTemplate.description)
  const [category, setCategory] = useState<SwarmTemplateCategory>(initialTemplate.category)
  const [mode, setMode] = useState<SwarmMode>(initialTemplate.mode)
  const [isolation, setIsolation] = useState<SwarmIsolationMode>(initialTemplate.isolation ?? 'shared')
  const [maxFixRounds, setMaxFixRounds] = useState(initialTemplate.maxFixRounds)
  const [maxConcurrency, setMaxConcurrency] = useState(initialTemplate.maxConcurrency)
  const [leadPrompt, setLeadPrompt] = useState(initialTemplate.leadPrompt)
  const [roles, setRoles] = useState<EditableRole[]>(() => initialTemplate.roles.map((r, idx) => ({
    ...r,
    rowKey: `init-role-${String(idx)}`,
  })))
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.workspaceId ?? '')
  const [localError, setLocalError] = useState<string | null>(null)

  const onNameChange = useCallback((e: ChangeEvent<HTMLInputElement>) => { setName(e.target.value) }, [])
  const onDescChange = useCallback((e: ChangeEvent<HTMLInputElement>) => { setDescription(e.target.value) }, [])
  const onCategoryChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setCategory(e.target.value as SwarmTemplateCategory)
  }, [])
  const onWorkspaceChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => { setWorkspaceId(e.target.value) }, [])
  const onModeChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => { setMode(e.target.value as SwarmMode) }, [])
  const onIsolationChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setIsolation(e.target.value as SwarmIsolationMode)
  }, [])
  const onFixRoundsChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setMaxFixRounds(Number(e.target.value))
  }, [])
  const onConcurrencyChange = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setMaxConcurrency(Number(e.target.value))
  }, [])
  const onLeadPromptChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => { setLeadPrompt(e.target.value) }, [])

  const updateRole = useCallback((rowKey: string, patch: RolePatch) => {
    setLocalError(null)
    setRoles(prev => prev.map((role) => {
      if (role.rowKey !== rowKey) return role
      const merged: EditableRole = {
        rowKey: role.rowKey,
        slug: patch.slug ?? role.slug,
        displayName: patch.displayName ?? role.displayName,
        color: patch.color ?? role.color,
        roleSummary: patch.roleSummary ?? role.roleSummary,
        systemPrompt: patch.systemPrompt ?? role.systemPrompt,
        writeAccess: patch.writeAccess ?? role.writeAccess,
        ...('modelRoute' in patch
          ? (patch.modelRoute === undefined ? {} : { modelRoute: patch.modelRoute })
          : (role.modelRoute === undefined ? {} : { modelRoute: role.modelRoute })),
        ...('skills' in patch
          ? (patch.skills === undefined ? {} : { skills: patch.skills })
          : (role.skills === undefined ? {} : { skills: role.skills })),
      }
      return merged
    }))
  }, [])

  const addRole = useCallback(() => {
    setLocalError(null)
    setRoles((prev) => {
      const nextIndex = prev.length + 1
      const color = ROLE_COLORS[nextIndex % ROLE_COLORS.length] ?? '#2563eb'
      const taken = new Set(prev.map(r => r.slug.trim().toLowerCase()))
      let seq = nextIndex
      while (taken.has(`member-${String(seq)}`)) seq += 1
      return [
        ...prev,
        {
          rowKey: makeRowKey(),
          slug: `member-${String(seq)}`,
          displayName: t('create.defaultMemberName', { index: seq }),
          color,
          roleSummary: t('create.defaultMemberSummary'),
          systemPrompt: t('create.defaultMemberPrompt'),
          writeAccess: 'inherit',
        },
      ]
    })
  }, [t])

  const removeRole = useCallback((rowKey: string) => {
    setRoles((prev) => {
      if (prev.length <= 1) {
        setLocalError(t('create.emptyRoles'))
        return prev
      }
      setLocalError(null)
      return prev.filter(r => r.rowKey !== rowKey)
    })
  }, [t])

  const buildDraft = useCallback((): SwarmTemplate => {
    const normalizedRoles: SwarmRoleSpec[] = roles.map(({ rowKey: _key, ...role }) => ({
      ...role,
      slug: role.slug.trim().toLowerCase(),
      displayName: role.displayName.trim(),
    }))
    return {
      id: initialTemplate.id,
      name: name.trim(),
      description: description.trim(),
      category,
      mode,
      isolation,
      maxFixRounds,
      maxConcurrency,
      leadPrompt,
      roles: normalizedRoles,
      ...initialTemplate.builtin === undefined ? {} : { builtin: initialTemplate.builtin },
    }
  }, [category, description, initialTemplate, isolation, leadPrompt, maxConcurrency, maxFixRounds, mode, name, roles])

  const handleSubmitRoom = useCallback(() => {
    const draft = buildDraft()
    const validation = validateSwarmDraft(draft, true, t)
    if (validation !== null) {
      setLocalError(validation)
      return
    }
    setLocalError(null)
    onSubmitRoom?.(draft, workspaceId)
  }, [buildDraft, onSubmitRoom, t, workspaceId])

  const handleSave = useCallback(() => {
    const draft = buildDraft()
    const validation = validateSwarmDraft(draft, false, t)
    if (validation !== null) {
      setLocalError(validation)
      return
    }
    setLocalError(null)
    onSaveTemplate(draft, editorMode !== 'edit-template')
  }, [buildDraft, editorMode, onSaveTemplate, t])

  const headingKey = editorMode === 'edit-template'
    ? 'create.editTemplateTitle'
    : editorMode === 'new-template'
      ? 'create.newTemplateTitle'
      : 'create.title'
  const shownError = localError ?? error

  const concurrencyChoices = CONCURRENCY_OPTIONS.includes(maxConcurrency as (typeof CONCURRENCY_OPTIONS)[number])
    ? CONCURRENCY_OPTIONS
    : [...CONCURRENCY_OPTIONS, maxConcurrency].sort((a, b) => a - b)

  return (
    <section className={css.editor}>
      <div className={css.editorHeader}>
        <h2 className={css.editorTitle}>{t(headingKey)}</h2>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t('create.cancel')}
        </Button>
      </div>

      <div className={css.formRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>
            {editorMode === 'create-room' ? t('create.roomName') : t('create.templateName')}
          </span>
          <Input value={name} onChange={onNameChange} />
        </label>
        {editorMode === 'create-room' && (
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('create.workspace')}</span>
            <select className={css.select} value={workspaceId} onChange={onWorkspaceChange}>
              <option value="">{t('create.workspaceNone')}</option>
              {workspaces.map(ws => (
                <option key={ws.workspaceId} value={ws.workspaceId}>
                  {ws.title} ({ws.path})
                </option>
              ))}
            </select>
          </label>
        )}
        {editorMode !== 'create-room' && (
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('create.category')}</span>
            <select className={css.select} value={category} onChange={onCategoryChange}>
              <option value="custom">{t('category.custom')}</option>
              <option value="creative">{t('category.creative')}</option>
              <option value="dev">{t('category.dev')}</option>
              <option value="research">{t('category.research')}</option>
              <option value="office">{t('category.office')}</option>
            </select>
          </label>
        )}
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.mode')}</span>
          <select className={css.select} value={mode} onChange={onModeChange}>
            <option value="coordinator">{t('mode.coordinator')}</option>
            <option value="roundtable">{t('mode.roundtable')}</option>
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('isolation.label')}</span>
          <select className={css.select} value={isolation} onChange={onIsolationChange}>
            <option value="shared">{t('isolation.shared')}</option>
            <option value="worktree">{t('isolation.worktree')}</option>
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.maxFixRounds')}</span>
          <select className={css.select} value={String(maxFixRounds)} onChange={onFixRoundsChange}>
            {FIX_ROUND_OPTIONS.map(n => (
              <option key={n} value={String(n)}>{String(n)}</option>
            ))}
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.maxConcurrency')}</span>
          <select className={css.select} value={String(maxConcurrency)} onChange={onConcurrencyChange}>
            {concurrencyChoices.map(n => (
              <option key={n} value={String(n)}>{String(n)}</option>
            ))}
          </select>
        </label>
      </div>

      {editorMode !== 'create-room' && (
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('create.templateDesc')}</span>
          <Input value={description} onChange={onDescChange} />
        </label>
      )}

      <label className={css.field}>
        <span className={css.fieldLabel}>{t('create.leadPrompt')}</span>
        <textarea className={css.textarea} value={leadPrompt} onChange={onLeadPromptChange} />
      </label>

      <div className={css.field}>
        <div className={css.editorHeader}>
          <span className={css.fieldLabel}>{t('create.roles', { count: roles.length })}</span>
          <Button size="sm" variant="outline" onClick={addRole}>{t('create.addRole')}</Button>
        </div>
        <div className={css.roleList}>
          {roles.map(role => (
            <RoleCardEditor
              key={role.rowKey}
              rowKey={role.rowKey}
              role={role}
              modelOptions={modelOptions}
              t={t}
              onUpdate={updateRole}
              onRemove={removeRole}
            />
          ))}
        </div>
      </div>

      {shownError !== null && <p className={css.error} role="alert">{shownError}</p>}
      <div className={css.actions}>
        {editorMode === 'create-room' && onSubmitRoom !== undefined && (
          <Button size="sm" disabled={busy} onClick={handleSubmitRoom}>
            {busy ? t('create.creating') : t('create.submit')}
          </Button>
        )}
        <Button size="sm" variant={editorMode === 'create-room' ? 'outline' : 'primary'} disabled={busy} onClick={handleSave}>
          {busy
            ? t('create.saving')
            : editorMode === 'edit-template'
              ? t('create.saveTemplate')
              : t('create.saveAsTemplate')}
        </Button>
      </div>
    </section>
  )
}
