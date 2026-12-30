// Which small screens have been confirmed: they keep a check mark in the list of the steps. Those of learning are kept
// until another day; the others go with the values on trial (recipe.ts), so for this tab only.
import { useSyncExternalStore } from 'react'

export type Flow = 'learn' | 'tune' | 'how' | 'make'
const keyOf = (flow: Flow) => `aibw.lab.seen.${flow}`
const storeOf = (flow: Flow) => (flow === 'learn' ? localStorage : sessionStorage)

function read(flow: Flow): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(storeOf(flow).getItem(keyOf(flow)) ?? '[]')
    return new Set(Array.isArray(kept) ? kept.filter((k) => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

const held: Partial<Record<Flow, ReadonlySet<string>>> = {}
const watchers = new Set<() => void>()
const get = (flow: Flow) => (held[flow] ??= read(flow))
function set(flow: Flow, seen: ReadonlySet<string>): void {
  held[flow] = seen
  try {
    storeOf(flow).setItem(keyOf(flow), JSON.stringify([...seen]))
  } catch {
    // The marks last until the page is loaded anew then.
  }
  watchers.forEach((tell) => tell())
}
/** Forgets what is held in memory, as loading the page anew does (for tests). */
export const reloadSeen = () => {
  delete held.learn
  delete held.tune
  delete held.how
  delete held.make
}

export function useSeen(flow: Flow) {
  const seen = useSyncExternalStore(
    (tell) => {
      watchers.add(tell)
      return () => watchers.delete(tell)
    },
    () => get(flow),
  )
  return {
    seen,
    see: (...names: string[]) => set(flow, new Set([...get(flow), ...names])),
    forget: () => set(flow, new Set()),
  }
}
