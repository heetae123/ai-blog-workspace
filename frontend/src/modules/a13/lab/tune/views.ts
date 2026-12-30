// The addresses of the settings, and how marks are judged.
import type { Part } from './recipe'

/** Ways that lead aside from the three small steps of a part, and back again. */
export const SIDES = {
  why: '왜 그런가요?',
  more: '왜 그런가요?',
  knobs: '숫자로 직접 정하기',
  marks: '채점 살펴보기',
} as const
export type Side = keyof typeof SIDES

/** 1 보기, 2 정하기, 3 시험하기. */
export const tunePath = (part?: Part | 'end', look = 1) => (part === undefined ? '/lab/tune' : part === 'end' ? '/lab/tune/end' : `/lab/tune/${part}/${look}`)
export const sidePath = (part: Part | 'end', side: Side, look = 1) => `/lab/tune/${part}/${side}/${look}`

/** One or two questions more or less may be luck. */
export const LUCK = 2
export const verdictOf = (right: number, base: number) => (Math.abs(right - base) <= LUCK ? 'same' : right > base ? 'good' : 'bad')
