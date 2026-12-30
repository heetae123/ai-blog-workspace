// The marks of the exam as dots, and what is behind them.
import { useDeferredValue, useState, type ReactNode } from 'react'
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { Choice } from '../controls'
import { grouped } from '../format'
import { useTall } from '../hooks'
import type { Look } from '../Looks'
import { Chart } from '../pictures/Chart'
import { useExam, useMarks, type LabExam, type LabScore } from './data'
import { KnobControl } from './parts'
import { changesOf, idle, KNOBS, knobOf, START, textOf, useRecipe, valueOf, withValue, type Knob, type KnobName, type Part, type Recipe } from './recipe'
import { Aside } from './TuneFlow'
import { LUCK, tunePath, verdictOf } from './views'

/** `right` of `total` filled; those that were right before and are not any more have a red edge. */
export function Dots({ right, was, total, label }: { right: number; was: number; total: number; label: string }) {
  return (
    <div className={total % 20 === 0 ? 'lab-dots lab-dots--20' : 'lab-dots'} role="img" aria-label={label}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={i < Math.min(right, was) ? 'lab-dot-right' : i < right ? 'lab-dot-new' : i < was ? 'lab-dot-lost' : undefined} />
      ))}
    </div>
  )
}

export interface Mark {
  title: string
  right: number
}
/** Before and after. */
export function Marked({ before, mine, total, unit }: { before: Mark; mine: Mark; total: number; unit: string }) {
  return (
    <div className="lab-trial">
      <section>
        <p>{before.title}</p>
        <strong>
          {before.right}
          <small>{unit}</small>
        </strong>
        <Dots right={before.right} was={before.right} total={total} label={`${total}개 가운데 ${before.right}개`} />
      </section>
      <span className="lab-trial-arrow" aria-hidden="true">
        →
      </span>
      <section className={`lab-trial-${verdictOf(mine.right, before.right)}`}>
        <p>{mine.title}</p>
        <strong>
          {mine.right}
          <small>{unit}</small>
        </strong>
        <Dots right={mine.right} was={before.right} total={total} label={`${total}개 가운데 ${mine.right}개`} />
      </section>
    </div>
  )
}
/** Nothing was changed: what each of the three cards would do, the one in use among them. */
export function Compared({ marks, now, total, unit }: { marks: readonly Mark[]; now: number; total: number; unit: string }) {
  return (
    <div className="lab-trial lab-trial--three">
      {marks.map((mark, i) => (
        <section key={mark.title} className={i === now ? 'lab-trial-same' : undefined}>
          <p>
            {mark.title} {i === now && <span className="lab-tag">기본 값</span>}
          </p>
          <strong>
            {mark.right}
            <small>{unit}</small>
          </strong>
          <Dots right={mark.right} was={mark.right} total={total} label={`${total}개 가운데 ${mark.right}개`} />
        </section>
      ))}
    </div>
  )
}

// ---- what is behind the marks ----

const FEW = 4

export function MovedList({ moved }: { moved: LabExam['moved'] }) {
  const [isAll, setAll] = useState(false)
  if (moved.length === 0) return <p className="lab-quiet">바꾸기 전에 맞힌 문제는 그대로 맞히고, 틀린 문제는 그대로 틀려요.</p>
  return (
    <>
      <ul className="lab-moved">
        {(isAll ? moved : moved.slice(0, FEW)).map((m) => (
          <li key={m.question}>
            <b className={m.is === null ? 'lab-bad' : 'lab-good'}>{m.is === null ? '맞음 → 틀림' : '틀림 → 맞음'}</b>
            <span>
              <b>{m.question}</b>
              <small>
                정답 문장: “{m.sentence}” <span className="lab-nowrap">({m.name})</span>
                <br />
                {m.is === null ? `기본 값으로는 ${m.was}번째 조각에 들어 있는데, 바꾸면 AI가 받지 못해요.` : `기본 값으로는 AI가 받지 못하는데, 바꾸면 ${m.is}번째 조각에 들어가요.`}
              </small>
            </span>
          </li>
        ))}
      </ul>
      {moved.length > FEW && !isAll && (
        <button type="button" className="lab-small-button" onClick={() => setAll(true)}>
          {moved.length}개 모두 보기
        </button>
      )}
    </>
  )
}

const STOPS: Partial<Record<KnobName, readonly number[]>> = {
  longest: [100, 150, 200, 300, 400, 500, 600, 800, 1000],
  overlap: [0, 1, 2, 3],
  repeat: [0, 0.4, 0.8, 1.2, 1.6, 2, 2.5, 3],
  length: [0, 0.25, 0.5, 0.75, 1],
  share: [0, 20, 40, 60, 80, 100],
  numbers: [4, 8, 16, 24, 32, 48, 64],
  candidates: [10, 20, 30, 40, 50],
  variety: [0, 10, 30, 50, 70, 90],
  pieces: [1, 2, 3, 4, 5, 6, 7, 8],
}
/** The questions that changed, one setting moved from its one end to the other, and how it is marked. */
export function TrialMarks({ part }: { part: Exclude<Part, 'answer'> }) {
  const { recipe } = useRecipe()
  const knobs = (KNOBS as readonly Knob[]).filter((k) => k.part === part)
  const [name, setName] = useState<KnobName>(part === 'cut' ? 'longest' : part === 'pick' ? 'pieces' : (knobs[0].name as KnobName))
  const knob = knobOf(name)
  // The slider stays smooth: the marks for a new value follow it.
  const slow = useDeferredValue(recipe)
  const chosen = valueOf(slow, knob)
  const stops = knob.options ? knob.options.map(([v]) => v) : [...new Set([...STOPS[name]!, Number(chosen)])].sort((a, b) => a - b)
  const { exam, scores, isError, retry } = useMarks(stops.map((v) => withValue(slow, knob, v)))
  const moved = useExam(recipe)
  const isNew = changesOf(recipe).some((k) => k.part !== 'answer')
  const total = exam?.n_questions ?? 90
  const height = useTall(260, 520)
  const done = scores.filter((s) => s !== undefined).length
  const failed = <ErrorState message="채점을 끝내지 못했어요." onRetry={retry} />
  const working = done < stops.length && (
    <p className="lab-small" role="status">
      채점하는 중… {stops.length}개 가운데 {done}개
    </p>
  )
  const which = knobs.length > 1 && <Choice label="무엇을 바꿔 볼까요?" value={name} options={knobs.map((k) => [k.name as KnobName, k.label] as const)} onChange={setName} />
  const table = <Table knob={knob} recipe={slow} stops={stops} scores={scores} chosen={chosen} />
  const mine = scores[stops.indexOf(chosen)]
  const looks: Look[] = [
    ...(isNew
      ? [
          {
            name: '채점이 바뀐 문제',
            title: moved.data ? (moved.data.moved.length ? `채점이 바뀐 문제는 ${moved.data.moved.length}개예요` : '맞고 틀린 문제가 모두 그대로예요') : '채점이 바뀐 문제를 찾고 있어요',
            sub: '기본 값과 내가 고른 값으로 같은 문제를 풀어 견줬어요.',
            body: moved.isError ? <ErrorState message="채점을 끝내지 못했어요." onRetry={() => void moved.refetch()} /> : moved.data ? <MovedList moved={moved.data.moved} /> : <LoadingState label={`문제 ${total}개를 풀어 보는 중…`} />,
          },
        ]
      : []),
    {
      name: '끝에서 끝까지',
      title: '값을 끝에서 끝까지 바꿔 봤어요',
      sub: '선이 높을수록 문제를 많이 맞힌 거예요. 나머지 값은 지금 고른 그대로 두었어요.',
      controls: (
        <>
          {which}
          <KnobControl name={name} hint={idle(name, recipe)} />
        </>
      ),
      body: isError ? (
        failed
      ) : knob.options ? (
        <>
          {table}
          {working}
        </>
      ) : (
        <>
          <Chart
            label={`${knob.label}에 따라 ${total}문제 중 맞힌 것. ${stops.map((v, i) => `${knob.text(v)}: ${scores[i]?.right ?? '채점 중'}`).join(', ')}.`}
            lines={[
              ...(exam ? [{ xs: [Number(stops[0]), Number(stops[stops.length - 1])], ys: [exam.base.right, exam.base.right], tone: 'lab-tone-other', dash: '6 5', name: `기본 ${exam.base.right}개` }] : []),
              { xs: stops.filter((_, i) => scores[i]).map(Number), ys: scores.flatMap((s) => (s ? [s.right] : [])), tone: 'lab-tone-base', thick: true },
            ]}
            x={[Number(stops[0]), Number(stops[stops.length - 1])]}
            y={[0, total]}
            xTicks={spaced(stops.map(Number)).map((v) => [v, knob.text(v).replace(/[자문장개]+$/, '')] as const)}
            yTicks={[0, 30, 60, 90].map((v) => [v, String(v)] as const)}
            xName={knob.label}
            height={height}
            names={100}
            spots={mine ? [{ x: Number(chosen), y: mine.right, tone: 'lab-tone-base', text: `고른 값 ${mine.right}개`, dy: 28, anchor: anchorOf(stops.map(Number), Number(chosen)) }] : []}
          />
          {working}
        </>
      ),
      say: exam && mine && done === stops.length ? told(knob, slow, stops, scores.flatMap((s) => (s ? [s] : [])), mine, exam.base) : undefined,
    },
    {
      name: '표로 보기',
      title: '숫자로 보면 이래요',
      sub: `${knob.label}만 바꿔 가며 ${total}문제씩 풀었어요.`,
      body: isError ? (
        failed
      ) : (
        <>
          {table}
          {working}
        </>
      ),
    },
    {
      name: '채점하는 방법',
      title: '이렇게 채점했어요',
      body: (
        <ol className="lab-how lab-how--big">
          <Told no={1}>
            예제 글 {exam?.n_texts ?? 22}편에서 <b>정답 문장이 어디 있는지 아는</b> 문제 {total}개를 냈어요.
          </Told>
          <Told no={2}>문제마다 고른 값으로 조각을 찾아, AI에게 줄 조각을 골랐어요.</Told>
          <Told no={3}>
            그 조각 안에 <b>정답 문장이 통째로</b> 들어 있으면 맞힌 것으로 셌어요. 들어 있지 않으면 AI가 아무리 똑똑해도 답할 수 없으니까요.
          </Told>
        </ol>
      ),
      say: '내 글에는 정답표가 없어서 예제 글로 채점해요.',
    },
  ]
  return <Aside part={part} side="marks" from={3} looks={looks} after={{ label: '알겠어요', to: tunePath(part, 3) }} />
}

const Told = ({ no, children }: { no: number; children: ReactNode }) => (
  <li>
    <span className="lab-no">{no}</span>
    <span>{children}</span>
  </li>
)

/** Near its ends a word would stand on the names of the axis. */
function anchorOf(stops: number[], value: number): 'start' | 'middle' | 'end' {
  const at = (value - stops[0]) / (stops[stops.length - 1] - stops[0])
  return at < 0.12 ? 'start' : at > 0.88 ? 'end' : 'middle'
}

/** Only the numbers that have room on the axis. */
function spaced(stops: number[]): number[] {
  const room = (stops[stops.length - 1] - stops[0]) / 12
  return stops.reduce<number[]>((kept, v, i) => (i === 0 || v - kept[kept.length - 1] >= room ? [...kept, v] : kept), [])
}

/** In words what the line shows. */
function told(knob: Knob, recipe: Recipe, stops: readonly (string | number)[], scores: readonly LabScore[], mine: LabScore, base: LabScore): ReactNode {
  const top = Math.max(...scores.map((s) => s.right))
  const spread = top - Math.min(...scores.map((s) => s.right))
  const best = stops.filter((_, i) => scores[i].right === top).map((v) => textOf(withValue(recipe, knob, v), knob))
  return (
    <>
      <b>
        고른 값은 {mine.right}개, 기본 값은 {base.right}개예요.
      </b>{' '}
      {spread <= LUCK ? `끝에서 끝까지 바꿔도 ${spread}개밖에 차이 나지 않아요.` : `이 가운데에서는 ${best.join(', ')}일 때 ${top}개로 가장 많이 맞혔어요.`}
    </>
  )
}

function Table({ knob, recipe, stops, scores, chosen }: { knob: Knob; recipe: Recipe; stops: readonly (string | number)[]; scores: readonly (LabScore | undefined)[]; chosen: string | number }) {
  return (
    <table className="lab-table">
      <thead>
        <tr>
          <th scope="col">{knob.label}</th>
          <th scope="col">맞힌 문제</th>
          <th scope="col">첫 번째 조각에서</th>
          <th scope="col">AI가 읽는 글자</th>
        </tr>
      </thead>
      <tbody>
        {stops.map((v, i) => (
          <tr key={v} className={v === chosen ? 'lab-changed' : undefined}>
            <th scope="row">
              {textOf(withValue(recipe, knob, v), knob)} {v === chosen && <span className="lab-tag">고른 값</span>}
              {v === valueOf(START, knob) && v !== chosen && <span className="lab-tag">기본 값</span>}
            </th>
            <td>{scores[i] ? <b>{scores[i].right}개</b> : '…'}</td>
            <td>{scores[i] ? `${scores[i].first}개` : '…'}</td>
            <td>{scores[i] ? `${grouped(scores[i].letters)}자` : '…'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
