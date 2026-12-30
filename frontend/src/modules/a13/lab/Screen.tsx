// One step of "신경망 배우기": its small screens inside of the frame, its place among the others out of steps.ts.
import { useParams } from 'react-router'
import { Looks, type Look } from './Looks'
import { useSeen } from './seen'
import { chapterOf, CHAPTERS, lastOf, stepPath, STEPS, type StepId } from './steps'

export function Screen({ step, looks }: { step: StepId; looks: readonly Look[] }) {
  const { n } = useParams()
  const { seen } = useSeen('learn')
  const at = chapterOf(step)
  const { name, steps } = CHAPTERS[at]
  const order = STEPS.indexOf(step)
  const next = STEPS[order + 1]
  const isDone = (id: StepId) => seen.has(`${id}/end`)
  const own = steps.find((s) => s.id === step)!
  const hasParts = steps.length > 1
  return (
    <Looks
      looks={looks}
      place={{
        flow: 'learn',
        id: step,
        head: '신경망 배우기',
        name: hasParts ? own.name : name,
        up: { label: 'RAG 실험실', to: '/lab' },
        stops: CHAPTERS.map((c) => ({ name: c.name, to: stepPath(c.steps[0].id), done: c.steps.every((s) => isDone(s.id)) })),
        at,
        parts: hasParts ? steps.map((s) => ({ name: s.name, to: stepPath(s.id), done: isDone(s.id), on: s.id === step })) : undefined,
        isCounted: hasParts,
        n,
        path: (k) => stepPath(step, k),
        before: order > 0 ? lastOf(STEPS[order - 1]) : undefined,
        after: !next ? { label: '다 배웠어요', to: '/lab' } : { label: chapterOf(next) === at ? '확인했어요' : `다음: ${CHAPTERS[chapterOf(next)].name}`, to: stepPath(next) },
      }}
    />
  )
}
