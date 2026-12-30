// The way through "신경망 배우기" (B02 8.5): eight chapters. A chapter is one step or a few; a step is a row of small
// screens, whose number is in the address.

interface Chapter {
  name: string
  steps: readonly { id: string; name: string }[]
}
export const CHAPTERS = [
  { name: '신경망 들여다보기', steps: [{ id: 'network', name: '신경망' }] },
  { name: '전선 바꿔 보기', steps: [{ id: 'wire', name: '전선' }] },
  { name: '배우는 방법', steps: [{ id: 'ways', name: '방법' }] },
  { name: '한 문제 풀기', steps: [{ id: 'one', name: '한 문제' }] },
  {
    name: '왜 모이나',
    steps: [
      { id: 'path', name: '걸어온 길' },
      { id: 'why', name: '모이는 이유' },
      { id: 'word', name: '낱말 눌러 보기' },
    ],
  },
  {
    name: '증거',
    steps: [
      { id: 'calc', name: '점은 숫자예요' },
      { id: 'check', name: '검산하기' },
      { id: 'swap', name: '문제 바꿔 보기' },
    ],
  },
  {
    name: '손실과 기울기',
    steps: [
      { id: 'loss', name: '손실' },
      { id: 'slope', name: '기울기' },
      { id: 'down', name: '내려가기' },
      { id: 'together', name: '같은 쪽으로' },
    ],
  },
  {
    name: '수식',
    steps: [
      { id: 'formulas', name: '한눈에 보기' },
      { id: 'f-cell', name: '가운데 칸' },
      { id: 'f-chance', name: '점수와 확률' },
      { id: 'f-loss', name: '손실 식' },
      { id: 'f-gradient', name: '기울기 식' },
      { id: 'f-update', name: '고치는 식' },
      { id: 'f-likeness', name: '비슷함 식' },
    ],
  },
] as const satisfies readonly Chapter[]

export type StepId = (typeof CHAPTERS)[number]['steps'][number]['id']
export const STEPS: readonly StepId[] = CHAPTERS.flatMap((c) => c.steps.map((s) => s.id))

export const isStep = (name: string | undefined): name is StepId => (STEPS as readonly string[]).includes(name ?? '')
export const stepPath = (step: StepId, at = 0) => `/lab/learn/${step}/${at + 1}`
export const lastOf = (step: StepId) => `/lab/learn/${step}/last`
export const chapterOf = (step: StepId) => CHAPTERS.findIndex((c) => c.steps.some((s) => s.id === step))
