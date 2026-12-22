import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { blockCount } from './blocks'
import { useAuth } from '../../app/shell/contexts'
import { getDriveStatus } from './api'
import { createRecoveryStore, pruneRecords, type StoreHandle } from './recovery'

export function editorEnv(): string {
  return String(import.meta.env.VITE_AIBW_ENV ?? import.meta.env.MODE ?? 'test')
}

const pruned = new Set<string>()

export function useEditorEnv(): { userId: string; env: string; handle: StoreHandle } {
  const { account } = useAuth()
  const env = editorEnv()
  const handle = useMemo(() => createRecoveryStore(env), [env])
  useEffect(() => {
    if (pruned.has(account.id)) return
    pruned.add(account.id)
    void pruneRecords(handle.store, account.id).catch(() => undefined)
  }, [account.id, handle])
  return { userId: account.id, env, handle }
}

export const a02Keys = {
  drive: (postId: string) => ['a02', 'drive', postId] as const,
  refs: (postId: string) => ['a02', 'refs', postId] as const,
  publish: (postId: string) => ['a02', 'publish', postId] as const,
}

/** Drive state of one post. Polls every 10 s (60 s while the tab is hidden) as long as it is not synced (16.4). */
export function useDriveSync(postId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: a02Keys.drive(postId ?? 'none'),
    queryFn: ({ signal }) => getDriveStatus(postId as string, signal),
    enabled: enabled && postId !== null,
    staleTime: 0,
    retry: false,
    refetchInterval: (q) => {
      const data = q.state.data
      if (!data || !data.connected || data.state === 'SYNCED') return false
      return typeof document !== 'undefined' && document.hidden ? 60_000 : 10_000
    },
  })
}

/** Number of blocks the reader sees (the empty post counts as 0). Re-renders on every editor transaction. */
export function useBlockCount(editor: Editor | null): number {
  const subscribe = useCallback(
    (cb: () => void) => {
      editor?.on('transaction', cb)
      return () => {
        editor?.off('transaction', cb)
      }
    },
    [editor],
  )
  return useSyncExternalStore(subscribe, () => (editor ? blockCount(editor) : 0))
}

/** wide = labelled buttons beside the block, mid = icon buttons, compact = phone layout (sheets). */
export type WidthMode = 'wide' | 'mid' | 'compact'

/** Layout by the width the editor really has (menu and right panel take their share), not by the window. */
export function useWidthMode(el: HTMLElement | null): WidthMode {
  const [mode, setMode] = useState<WidthMode>('wide')
  useLayoutEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const apply = () => {
      const w = el.clientWidth
      if (w > 0) setMode(w >= 1006 ? 'wide' : w >= 720 ? 'mid' : 'compact')
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return mode
}
