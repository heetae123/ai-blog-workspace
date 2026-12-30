// 1 cutting the texts, and how a piece comes about.
import { useEffect, useRef } from 'react'
import { Box } from '../controls'
import { grouped } from '../format'
import type { Look } from '../Looks'
import { useTry, type LabTry, type LabView } from './data'
import { givenOf, trialOf } from './mix'
import { KnobControl, Numbers, Options, Source } from './parts'
import { knobOf, textOf, useRecipe } from './recipe'
import { sayOf } from './say'
import { Aside, Main } from './TuneFlow'
import { useTrial } from './useTrial'
import { sidePath, tunePath } from './views'

const longest = knobOf('longest')
/** What stands between two places of the sheet, in one line. */
const lineOf = (data: LabTry, from: number, to: number) => data.sheet.slice(from, to).trim().replace(/\s+/g, ' ')

export function Cut() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const trial = useTrial('cut')
  const looks: Look[] = [
    {
      name: '보기',
      title: '긴 글을 작은 조각으로 잘라요',
      sub: '글이 길면 답이 어디 있는지 찾기 어려워서, 먼저 나눠 둡니다.',
      body: <Numbers of={tried}>{(data) => <Cutting data={data} view={trialOf(data)} />}</Numbers>,
      why: { label: '왜 자르나요?', to: sidePath('cut', 'why') },
    },
    {
      name: '정하기',
      title: '얼마나 길게 자를까요?',
      sub: '하나를 누르면 그림이 바로 바뀝니다.',
      controls: <Options part="cut" />,
      body: <Numbers of={tried}>{(data) => <Tiles data={data} />}</Numbers>,
      say: sayOf(recipe),
      next: { label: '이렇게 자르기', to: tunePath('cut', 3) },
    },
    trial,
  ]
  return <Main part="cut" looks={looks} />
}

// ---- pictures ----

/** A text at the left, its first pieces at the right. */
export function Cutting({ data, view }: { data: LabTry; view: LabView }) {
  const { pieces, n_pieces } = view.cuts[0] ?? { pieces: [], n_pieces: 0 }
  const shown = pieces.filter(([start]) => start < data.sheet.length).slice(0, 2)
  if (shown.length === 0) return <p>아직 글이 없어요.</p>
  const name = data.texts[0].name
  // The sheet begins with the title, which stands above it already.
  const body = data.sheet.startsWith(name) ? data.sheet.slice(name.length).trimStart() : data.sheet
  return (
    <>
      <div className="lab-cutting">
        <div className="lab-paper">
          <h2>{name}</h2>
          <p>{body}</p>
        </div>
        <span className="lab-trial-arrow" aria-hidden="true">
          →
        </span>
        <div className="lab-cut-pieces">
          {shown.map(([start, end], i) => (
            <div className="lab-tile lab-tile--big" key={i}>
              <b>{i + 1}번째 조각</b>
              <p>{lineOf(data, start, end)}</p>
              <small>{grouped(end - start)}자</small>
            </div>
          ))}
          {n_pieces > shown.length && <p className="lab-muted">… 이 글은 모두 {n_pieces}조각이에요</p>}
        </div>
      </div>
      <Source data={data} />
    </>
  )
}

const MOST_TILES = 9

/** Every piece of one text as a tile; `twice`: with the part that the piece before has as well. */
export function Tiles({ data, twice }: { data: LabTry; twice?: boolean }) {
  const view = trialOf(data)
  const [now, mine] = [data.now.cuts[0], view.cuts[0]]
  if (!mine) return <p>아직 글이 없어요.</p>
  const shown = mine.pieces.filter(([start]) => start < data.sheet.length).slice(0, MOST_TILES)
  return (
    <>
      <h2 className="lab-picture-head">
        ‘{data.texts[0].name}’ 글이 <span className="lab-blue">{mine.n_pieces}조각</span>이 돼요{' '}
        {mine.n_pieces !== now.n_pieces && <small>기본 값으로는 {now.n_pieces}조각</small>}
      </h2>
      <ol className={shown.length === 1 ? 'lab-tiles lab-tiles--one' : 'lab-tiles'}>
        {shown.map(([start, end], i) => {
          const shared = twice && i > 0 ? Math.max(0, shown[i - 1][1] - start) : 0
          return (
            <li className="lab-tile" key={i}>
              <b>{i + 1}</b>
              <p>
                {shared > 0 && <mark>{lineOf(data, start, start + shared)}</mark>} {lineOf(data, start + shared, end)}
              </p>
              <small>
                {grouped(end - start)}자{shared > 0 && ` · 앞 조각과 ${grouped(shared)}자 겹침`}
              </small>
            </li>
          )
        })}
      </ol>
      {mine.n_pieces > shown.length && <p className="lab-muted">… 외 {mine.n_pieces - shown.length}조각</p>}
    </>
  )
}

/** All texts as bars, cut where the settings cut them. */
function Bars({ data }: { data: LabTry }) {
  const view = trialOf(data)
  const most = Math.max(1, ...data.texts.map((t) => t.letters))
  return (
    <>
      <h2 className="lab-picture-head">
        모든 글이 <span className="lab-blue">{grouped(view.n_pieces)}조각</span>이 돼요 {view.n_pieces !== data.now.n_pieces && <small>기본 값으로는 {grouped(data.now.n_pieces)}조각</small>}
      </h2>
      {data.texts.map((text, i) => {
        const { pieces, n_pieces } = view.cuts[i]
        const x = (letter: number) => (letter / most) * 1000
        return (
          <div className="lab-cut" key={i}>
            <span>{text.name}</span>
            <svg viewBox="0 0 1000 26" preserveAspectRatio="none" role="img" aria-label={`${text.name}: ${grouped(text.letters)}자를 ${n_pieces}조각으로 자름`}>
              <rect className="lab-cut-new" width={x(text.letters)} height="26" rx="3" />
              {pieces.slice(1).map(([start], at) => {
                const end = pieces[at][1]
                // Where a piece begins inside of the one before, both have the text; else the cut is a gap.
                return end > start ? <rect key={at} className="lab-cut-twice" x={x(start)} width={x(end - start)} height="26" /> : <rect key={at} fill="var(--surface)" x={x(start) - 1.5} width="3" height="26" />
              })}
            </svg>
            <b>{n_pieces}조각</b>
          </div>
        )
      })}
      <p className="lab-small">
        <i className="lab-key" style={{ background: 'var(--lab-wire-on)' }} />
        앞 조각과 겹친 곳
      </p>
    </>
  )
}

// ---- by their numbers ----

export function CutKnobs() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const looks: Look[] = [
    {
      name: '조각의 길이',
      title: '한 조각에 몇 자까지 담을까요?',
      controls: <KnobControl name="longest" hint="100자부터 1,000자까지" />,
      body: <Numbers of={tried}>{(data) => <Bars data={data} />}</Numbers>,
      say: '작을수록 콕 집어 찾고, 클수록 앞뒤 이야기가 함께 와요.',
    },
    {
      name: '겹치기',
      title: '앞 조각과 얼마나 겹칠까요?',
      controls: <KnobControl name="overlap" hint="이야기가 잘린 자리를 이어 줍니다" />,
      body: <Numbers of={tried}>{(data) => <Tiles data={data} twice />}</Numbers>,
      say: '색칠한 곳은 앞 조각에도 들어 있는 문장이에요. 이야기가 가운데에서 끊기지 않게 해 줍니다.',
    },
    {
      name: '자르는 곳',
      title: '어디에서 자를까요?',
      controls: <KnobControl name="where" />,
      body: <Numbers of={tried}>{(data) => <Tiles data={data} />}</Numbers>,
      say: { sentence: '문장이 끝나는 자리에서 잘라서, 말이 가운데에서 끊기지 않아요.', heading: '소제목이 나올 때마다 새 조각을 시작해요. 너무 길면 문장 끝에서 더 잘라요.', fixed: '글자를 세어 가까운 빈칸에서 잘라요. 문장은 가운데에서 끊길 수 있어요.' }[recipe.cut.where],
    },
  ]
  return <Aside part="cut" side="knobs" from={2} looks={looks} after={{ label: '이 값으로 시험하기', to: tunePath('cut', 3) }} />
}

// ---- how a piece comes about ----

export function CutWhy() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const data = tried.data
  const pieces = data ? (trialOf(data).cuts[0]?.pieces ?? []) : []
  const most = textOf(recipe, longest)
  const { where, overlap } = recipe.cut
  const looks: Look[] = [
    {
      name: '왜 자르나',
      title: '글을 다 주면 읽을 것이 너무 많아요',
      sub: '질문 하나에 필요한 것은 보통 몇 문장뿐이에요.',
      body: <Numbers of={tried}>{(d) => <Less data={d} />}</Numbers>,
      say: '잘라 두면, 질문에 맞는 조각만 골라서 AI에게 줄 수 있어요.',
    },
    {
      name: '첫 번째 조각',
      title: { sentence: `문장을 ${most}까지 차례로 담아요`, heading: '소제목이 나올 때까지 담아요', fixed: `글자를 ${most}까지 세어요` }[where],
      sub: { sentence: '다음 문장을 담으면 넘칠 때, 거기서 조각을 끝냅니다.', heading: `소제목 아래가 ${most}보다 길면 문장 끝에서 더 자릅니다.`, fixed: '낱말이 잘리지 않게 가까운 빈칸에서 자릅니다.' }[where],
      body: <Numbers of={tried}>{(d) => <Sheet data={d} at={0} />}</Numbers>,
    },
    ...(pieces.length > 1 || !data
      ? [
          {
            name: '두 번째 조각',
            title: overlap && where !== 'heading' ? '앞 조각의 끝부터 다시 담아요' : '이어서 다음 조각을 담아요',
            sub: overlap && where !== 'heading' ? `${textOf(recipe, knobOf('overlap'))}만큼 겹쳐 두면, 이야기가 끊기지 않아요.` : '글이 끝날 때까지 되풀이합니다.',
            body: <Numbers of={tried}>{(d) => <Sheet data={d} at={1} />}</Numbers>,
          },
        ]
      : []),
  ]
  return <Aside part="cut" side="why" from={1} name="왜 자르나요?" looks={looks} after={{ label: '이제 정하기', to: tunePath('cut', 2) }} />
}

/** All that was written, and what the AI is given of it. */
function Less({ data }: { data: LabTry }) {
  const view = trialOf(data)
  // Of the texts that are not drawn only the number is known.
  const all = data.texts.reduce((sum, t) => sum + t.letters, 0)
  const rows = [
    { name: data.texts.length < data.n_texts ? `글 ${data.n_texts}편 중 ${data.texts.length}편만 해도` : `글 ${data.n_texts}편 모두`, letters: all, tone: undefined },
    { name: `고른 조각 ${givenOf(view).length}개`, letters: view.letters, tone: 'lab-bars-on' },
  ]
  const most = Math.max(all, view.letters, 1)
  return (
    <ul className="lab-less">
      {rows.map((row) => (
        <li key={row.name} className={row.tone}>
          <span>{row.name}</span>
          <span className="lab-meter" aria-hidden="true">
            <i style={{ width: `${(row.letters / most) * 100}%` }} />
          </span>
          <b>{grouped(row.letters)}자</b>
        </li>
      ))}
    </ul>
  )
}

/** Where the next sentence would end: only to tell why a piece could not take it, so a wrong guess is not told. */
function withTheNext(sheet: string, end: number): number | undefined {
  const rest = /^\s*[^\n]*?(?:[.!?](?=\s|$)|\n|$)/.exec(sheet.slice(end))
  return rest && rest[0].trim() ? end + rest[0].trimEnd().length : undefined
}

/** The text with one of its pieces marked, and how long that piece is. */
function Sheet({ data, at }: { data: LabTry; at: number }) {
  const view = trialOf(data)
  const { sheet } = data
  const pieces = (view.cuts[0]?.pieces ?? []).filter(([start]) => start < sheet.length)
  const mark = useRef<HTMLElement>(null)
  useEffect(() => {
    const paper = mark.current?.parentElement
    if (paper && mark.current) paper.scrollTop = mark.current.offsetTop - paper.clientHeight / 4
  }, [at, view])
  if (!pieces[at]) return <p>이 글은 짧아서 조각이 하나예요.</p>
  const [start, end] = pieces[at]
  const shared = at > 0 ? Math.max(0, pieces[at - 1][1] - start) : 0
  const most = view.recipe.cut.longest
  const longer = view.recipe.cut.where === 'sentence' && at + 1 < pieces.length ? withTheNext(sheet, end) : undefined
  return (
    <div className="lab-row lab-row--sheet">
      <Box title={data.texts[0].name} aside={`${at + 1}번째 조각 / ${view.cuts[0].n_pieces}조각`}>
        <div className="lab-sheet" tabIndex={0} role="region" aria-label={`${data.texts[0].name}의 글. ${at + 1}번째 조각에 색이 칠해져 있습니다.`}>
          <span>{sheet.slice(0, start)}</span>
          <mark ref={mark} className={shared ? 'lab-twice' : undefined}>
            {sheet.slice(start, shared ? start + shared : end)}
          </mark>
          {shared > 0 && <mark>{sheet.slice(start + shared, end)}</mark>}
          <span>{sheet.slice(end)}</span>
        </div>
      </Box>
      <div className="lab-aside-facts">
        <p className="lab-huge">
          {grouped(end - start)}자 <small>/ 최대 {grouped(most)}자</small>
        </p>
        <span className="lab-meter" aria-hidden="true">
          <i style={{ width: `${Math.min(100, ((end - start) / most) * 100)}%` }} />
        </span>
        <p>
          {longer && longer - start > most ? (
            <>
              다음 문장까지 담으면 <b>{grouped(longer - start)}자</b>가 되어 {grouped(most)}자를 넘어요. 그래서 여기서 끝냈습니다.
            </>
          ) : at + 1 < pieces.length ? (
            <>여기에서 조각이 끝나고, 다음 조각이 시작돼요.</>
          ) : (
            <>글이 끝나서 마지막 조각이 됐어요.</>
          )}
        </p>
        {shared > 0 && (
          <p>
            <i className="lab-key" style={{ background: 'var(--lab-t1)' }} />
            앞의 <b>{grouped(shared)}자</b>는 앞 조각에도 들어 있어요.
          </p>
        )}
      </div>
    </div>
  )
}
