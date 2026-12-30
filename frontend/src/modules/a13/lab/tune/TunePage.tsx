// The settings of the RAG lab, one thing at a time (docs/planning/B02_RAG_LAB_2D.md 8.5). The part and its small step are
// in the address; the values on trial are kept in recipe.ts.
import type { ComponentType } from 'react'
import { Navigate, useParams } from 'react-router'
import { Answer, AnswerKnobs, AnswerMarks, AnswerMore, AnswerWhy } from './answer'
import { Cut, CutKnobs, CutWhy } from './cut'
import { End, EndMarks } from './end'
import { Meaning, MeaningKnobs, MeaningMore, MeaningWhy } from './meaning'
import { Pick, PickKnobs, PickWhy } from './pick'
import type { Part } from './recipe'
import { Start } from './start'
import { TrialMarks } from './trial'
import { tunePath, type Side } from './views'
import { Words, WordsKnobs, WordsWhy } from './words'

const PAGES: Record<Part | 'end', { main: ComponentType } & Partial<Record<Side, ComponentType>>> = {
  cut: { main: Cut, why: CutWhy, knobs: CutKnobs, marks: () => <TrialMarks part="cut" /> },
  words: { main: Words, why: WordsWhy, knobs: WordsKnobs, marks: () => <TrialMarks part="words" /> },
  meaning: { main: Meaning, why: MeaningWhy, more: MeaningMore, knobs: MeaningKnobs, marks: () => <TrialMarks part="meaning" /> },
  pick: { main: Pick, why: PickWhy, knobs: PickKnobs, marks: () => <TrialMarks part="pick" /> },
  answer: { main: Answer, why: AnswerWhy, more: AnswerMore, knobs: AnswerKnobs, marks: AnswerMarks },
  end: { main: End, marks: EndMarks },
}

export default function TunePage() {
  const { part, view } = useParams()
  if (part === undefined) return <Start />
  const pages = (PAGES as Record<string, Partial<Record<string, ComponentType>> | undefined>)[part]
  const name = view === undefined || /^\d+$/.test(view) || view === 'last' ? 'main' : view
  const Found = pages && Object.hasOwn(pages, name) ? pages[name] : undefined
  return Found ? <Found key={`${part}/${name}`} /> : <Navigate to={tunePath()} replace />
}
