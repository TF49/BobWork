/** The Douyin page: the video library, creator monitoring, the processing queue, and one work's detail. */

import { useEffect, useId, useState, type ReactNode } from 'react'
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DouyinCreator, DouyinCreatorPatch, DouyinLogin, DouyinWorkDetail, DouyinWorkPage, DouyinWorkQuery,
} from '../types.ts'
import { CreatorsTab } from './CreatorsTab.tsx'
import { JobsTab } from './JobsTab.tsx'
import { LibraryTab } from './LibraryTab.tsx'
import type { NS } from './locales.ts'
import type { OverviewView } from './overview-source.ts'
import type { CallFailed, DouyinResult } from './parts.tsx'
import { WorkDetail } from './WorkDetail.tsx'
import css from './DouyinPage.module.css'

export type { CallFailed, DouyinResult } from './parts.tsx'

/** Operations and the mirrored overview the page receives. */
export interface DouyinPageInjected {
  readonly hooks: { readonly bobDouyinOverview: SnapshotStore<OverviewView> }
  /** Follow the overview until the returned release runs. */
  readonly watch: () => () => void
  readonly works: (query: DouyinWorkQuery) => Promise<DouyinWorkPage | CallFailed>
  readonly work: (awemeId: string) => Promise<DouyinResult<DouyinWorkDetail>>
  readonly analyze: (share: string) => Promise<DouyinResult<{ readonly status: 'queued'; readonly awemeId: string }>>
  readonly retry: (awemeId: string, reanalyze: boolean) => Promise<DouyinResult<{ readonly status: 'queued' }>>
  readonly cancel: (awemeId: string) => Promise<DouyinResult<{ readonly status: 'cancelled' }>>
  readonly removeWork: (awemeId: string) => Promise<DouyinResult<{ readonly status: 'removed' }>>
  readonly markdown: (awemeId: string) => Promise<DouyinResult<{ readonly status: 'markdown'; readonly text: string }>>
  readonly reveal: (awemeId: string) => Promise<DouyinResult<{ readonly status: 'shown' }>>
  readonly addCreator: (input: string, intervalHours: number, maxPerCheck: number) => Promise<DouyinResult<DouyinCreator>>
  readonly updateCreator: (id: string, patch: DouyinCreatorPatch) => Promise<DouyinResult<DouyinCreator>>
  readonly removeCreator: (id: string) => Promise<DouyinResult<{ readonly status: 'removed' }>>
  readonly checkNow: (id: string) => Promise<DouyinResult<{ readonly status: 'scheduled' }>>
  /** Open the visible Douyin window; resolves with the sign-in state once the user closes it. */
  readonly openDouyin: () => Promise<DouyinLogin | CallFailed>
  readonly signOut: () => Promise<DouyinLogin | CallFailed>
  /** Save a Markdown file through the platform's save; resolves whether it was saved or its download started. */
  readonly saveMarkdown: (text: string, name: string) => Promise<'saved' | 'cancelled' | 'failed'>
}

/** Full props of the page. */
export type DouyinPageProps = PropsRuntime<'main'> & InjectFace<DouyinPageInjected> & PropsLocale<typeof NS>

type Tab = 'library' | 'creators' | 'jobs'

/**
 * Render the Douyin page: the title and intro, then three tabs. The video library takes a pasted share text, searches
 * and filters the works, and pages through them; Creators shows the Douyin sign-in and the monitored creators with
 * their settings; Queue lists the works being processed and those that failed. Opening a work replaces the tab's
 * content with its detail until the user goes back or picks a tab. The page follows the overview while it is shown.
 * @param props - the Douyin operations, the overview hook, and copy.
 * @returns the page.
 */
export function DouyinPage(props: DouyinPageProps): ReactNode {
  const { t, watch, useBobDouyinOverview } = props
  const id = useId()
  const titleId = `${id}-title`
  const [tab, setTab] = useState<Tab>('library')
  const [detail, setDetail] = useState<string>()
  useEffect(() => watch(), [watch])
  const view = useBobDouyinOverview(value => value)
  const overview = view.state === 'loading' ? undefined : view.overview
  const tabOf = (value: Tab) => ({ value, label: t(`tab.${value}`), id: `${id}-${value}`, panelId: `${id}-${value}-panel` })
  const tabs = [tabOf('library'), tabOf('creators'), tabOf('jobs')] as const
  const selected = tabOf(tab)
  return (
    <section className={css.page} data-bob-douyin-page="" aria-labelledby={titleId}>
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading} data-window-drag="">
            <h1 id={titleId}>{t('title')}</h1>
          </header>
          <p className={css.intro}>{t('intro')}</p>
          <SegmentedTabs items={tabs} value={tab} label={t('tabs')} className={css.tabs}
            onChange={(next) => {
              setDetail(undefined)
              setTab(next)
            }} />
          {view.state === 'down' ? <p className={css.muted} role="status">{t('down')}</p> : null}
          <div role="tabpanel" id={selected.panelId} aria-labelledby={selected.id} className={css.panel}>
            {detail !== undefined
              ? (
                <WorkDetail key={detail} awemeId={detail} revision={overview?.revision} canReveal={overview?.choices.reveal === true} t={t}
                  back={() => { setDetail(undefined) }}
                  work={props.work} retry={props.retry} cancel={props.cancel} removeWork={props.removeWork}
                  markdown={props.markdown} reveal={props.reveal} saveMarkdown={props.saveMarkdown} />
              )
              : tab === 'library'
                ? <LibraryTab works={props.works} analyze={props.analyze} overview={overview} open={setDetail} t={t} />
                : tab === 'creators'
                  ? (
                    <CreatorsTab view={view} t={t} addCreator={props.addCreator} updateCreator={props.updateCreator}
                      removeCreator={props.removeCreator} checkNow={props.checkNow} openDouyin={props.openDouyin} signOut={props.signOut} />
                  )
                  : <JobsTab overview={overview} works={props.works} cancel={props.cancel} retry={props.retry} open={setDetail} t={t} />}
          </div>
        </div>
      </div>
    </section>
  )
}
