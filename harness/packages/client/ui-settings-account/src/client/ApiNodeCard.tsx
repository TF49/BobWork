/** Models page card where the person chooses the line model requests go through: the site, or a node it lists. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BobApiNode, BobApiNodeList, BobFailure } from '@deepseek-ai/dsh-bob-account/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './ModelKeysSection.module.css'

/** Host operations of the card. */
export interface ApiNodeCardOperations {
  /** @returns the site and the nodes it lists. Rejects when the Host is unreachable. */
  listApiNodes: () => Promise<BobApiNodeList>
  /**
   * Send model requests through one line.
   * @param id - the node's id, or empty for the site itself.
   * @returns the lines after the choice, or why the choice was refused. Rejects when the Host is unreachable.
   */
  selectApiNode: (id: string) => Promise<BobApiNodeList | BobFailure>
}

/** Props of {@link ApiNodeCard}. */
export type ApiNodeCardProps = PropsLocale<'settings.account'> & ApiNodeCardOperations & {
  /** Whether recent model requests failed to connect, so another line is worth trying. */
  trouble: boolean
}

/**
 * Lists the lines when the site offers more than its own; renders nothing otherwise.
 * @param props - locale bindings, the Host operations and whether connections failed lately.
 * @returns the card, or nothing.
 */
export function ApiNodeCard({ t, listApiNodes, selectApiNode, trouble }: ApiNodeCardProps) {
  const [nodes, setNodes] = useState<readonly BobApiNode[]>([])
  const [pending, setPending] = useState<string | undefined>()
  const [failed, setFailed] = useState(false)
  // A choice answered after a newer one, or after the page closed, is dropped.
  const generation = useRef(0)

  useEffect(() => {
    const current = ++generation.current
    listApiNodes().then((list) => { if (current === generation.current) setNodes(list.nodes) }, () => {
      // The Host is unreachable; the card stays hidden and the page reports the connection.
    })
    return () => { generation.current++ }
  }, [listApiNodes])

  const choose = useCallback(async (node: BobApiNode) => {
    if (pending !== undefined || node.selected) return
    const current = ++generation.current
    setPending(node.id)
    setFailed(false)
    try {
      const result = await selectApiNode(node.id)
      if (current !== generation.current) return
      if (result.status === 'failed') setFailed(true)
      else setNodes(result.nodes)
    } catch (_unreachable) {
      // The Host connection failed; the choice did not reach it.
      if (current === generation.current) setFailed(true)
    } finally {
      if (current === generation.current) setPending(undefined)
    }
  }, [pending, selectApiNode])

  if (nodes.length < 2) return null
  return (
    <div className={css.card}>
      <div className={css.header}>
        <div className={css.headerCopy}>
          <span className={css.title}>{t('keysNodesTitle')}</span>
          <span className={css.description}>{t('keysNodesDescription')}</span>
        </div>
      </div>
      {trouble && <p className={css.warning} role="alert">{t('keysNodesTrouble')}</p>}
      {failed && <p className={css.warning} role="alert">{t('keysNodeFailed')}</p>}
      <div className={css.keys} role="radiogroup" aria-label={t('keysNodesTitle')}>
        {nodes.map(node => (
          <button key={node.id} type="button" role="radio" aria-checked={node.selected} className={css.key}
            data-selected={node.selected} data-busy={pending === node.id}
            disabled={pending !== undefined && pending !== node.id}
            onClick={() => { void choose(node) }}>
            <span className={css.radio} aria-hidden="true" />
            <span className={css.keyCopy}>
              <span className={css.keyName}>{node.id === '' ? t('keysNodeDefault') : node.name}</span>
              <span className={css.keyMeta}>{new URL(node.origin).host}</span>
            </span>
            {node.selected && <span className={css.inUse}>{t('keysInUse')}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}
