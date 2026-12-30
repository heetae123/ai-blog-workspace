// The ways through the settings (B02 8.5). Every part has three small steps: 보기, 정하기, 시험하기. What goes deeper is
// a way of its own that starts at one of them and leads back.
import { useParams } from 'react-router'
import { Looks, type Go, type Look } from '../Looks'
import { PART_NAMES, PARTS, type Part } from './recipe'
import { afterOf, useStops } from './stops'
import { SIDES, sidePath, tunePath, type Side } from './views'
import './tune.css'

export function Main({ part, looks }: { part: Part; looks: readonly Look[] }) {
  const { view } = useParams()
  const stops = useStops()
  const at = PARTS.indexOf(part)
  return (
    <Looks
      looks={looks}
      place={{
        flow: 'tune',
        id: part,
        head: 'RAG 만들기',
        name: PART_NAMES[part].title,
        up: { label: '처음 화면', to: tunePath() },
        stops,
        at,
        n: view,
        path: (k) => tunePath(part, k + 1),
        before: at > 0 ? tunePath(PARTS[at - 1], 3) : tunePath(),
        after: afterOf(part),
      }}
    />
  )
}

/** A way aside: it starts from one of the small steps (`from`) and leads to another, or back to the same. */
export function Aside(props: { part: Part | 'end'; side: Side; from: number; after: Go; looks: readonly Look[]; name?: string }) {
  const { part, side, from, name = SIDES[side] } = props
  const { n } = useParams()
  const title = part === 'end' ? '모두 확인' : PART_NAMES[part].title
  return (
    <Looks
      looks={props.looks}
      place={{
        flow: 'tune',
        id: `${part}/${side}`,
        head: `${title} · ${name}`,
        name,
        isCounted: true,
        up: { label: title, to: tunePath(part, from) },
        n,
        path: (k) => sidePath(part, side, k + 1),
        before: tunePath(part, from),
        after: props.after,
      }}
    />
  )
}
