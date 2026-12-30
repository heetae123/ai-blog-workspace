// Width of a picture, a long calculation in small portions, and the replay of the rounds.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ROUNDS } from './engine'

/** The width that a picture has on the screen, so that it is drawn in real pixels and its letters keep their size. */
export function useWidth(initial = 720): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(initial)
  // Measured before the first drawing, so that no picture is seen in a width that is not its own.
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return undefined
    if (element.clientWidth > 0) setWidth(element.clientWidth)
    if (typeof ResizeObserver !== 'function') return undefined
    const watch = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width))
    })
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return [ref, width]
}

/** The height that is left for the one picture of a screen: that of the window without the title and the buttons. */
export function useTall(least: number, most: number): number {
  const [room, setRoom] = useState(most)
  useLayoutEffect(() => {
    const measure = () => {
      const page = document.querySelector('.page.lab')
      const zoom = (page && Number(getComputedStyle(page).getPropertyValue('--lab-zoom'))) || 1
      setRoom(Math.round(window.innerHeight / zoom) - 440)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])
  return Math.min(most, Math.max(least, room))
}

const results = new Map<string, unknown>()
/** Forgets finished calculations (for tests). */
export const forgetJobs = () => results.clear()

/**
 * Runs a generator a little at a time, so that the page stays usable. It yields how far it is and returns the result,
 * which is kept under `key`: coming back to a screen does not calculate again.
 */
export function useJob<T, P = number>(key: string, make: () => Generator<P, T>): { result: T | undefined; progress: P | undefined } {
  const [state, setState] = useState<{ key: string; progress?: P }>({ key })
  const maker = useRef(make)
  useEffect(() => {
    maker.current = make
  })
  useEffect(() => {
    if (results.has(key)) return undefined
    const job = maker.current()
    let timer: ReturnType<typeof setTimeout>
    // Once the reader has gone on, the address has changed before the next screen is drawn: stop at once, or the
    // portions would take the time that drawing it needs.
    const here = window.location.pathname
    const work = () => {
      if (window.location.pathname !== here) return
      const until = Date.now() + 40
      let turn = job.next()
      while (!turn.done && Date.now() < until) turn = job.next()
      if (turn.done) results.set(key, turn.value)
      setState({ key, progress: turn.done ? undefined : turn.value })
      if (!turn.done) timer = setTimeout(work, 0)
    }
    timer = setTimeout(work, 30)
    return () => clearTimeout(timer)
  }, [key])
  const result = results.get(key) as T | undefined
  return { result, progress: state.key === key ? state.progress : undefined }
}

const calm = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The round on show. `play` runs through all of them from the start; who asked for less motion gets the end at once. */
export function useRounds(initial = ROUNDS) {
  const [round, setRound] = useState(initial)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return undefined
    const timer = setInterval(() => {
      setRound((r) => {
        if (r + 1 >= ROUNDS) setPlaying(false)
        return Math.min(ROUNDS, r + 1)
      })
    }, 90)
    return () => clearInterval(timer)
  }, [playing])
  const choose = useCallback((next: number) => {
    setPlaying(false)
    setRound(next)
  }, [])
  const play = useCallback(() => {
    if (calm()) return choose(ROUNDS)
    setRound(0)
    setPlaying(true)
  }, [choose])
  return { round, playing, choose, play }
}

/** A screen that was reached from another one starts at its top, where the title is. */
export function useTitle(screen: string) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.documentElement.scrollTop = 0
    if (window.history.state?.idx > 0) title.current?.focus({ preventScroll: true })
  }, [screen])
  return title
}
