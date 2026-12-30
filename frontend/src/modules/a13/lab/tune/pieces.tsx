// A piece of a text, the words of the question in it, and which pieces the AI is given: shared by the screens of scoring
// and picking.
import type { ReactNode } from 'react'
import { Say } from '../controls'
import type { LabPiece, LabTry, LabView } from './data'
import { linesOf, nameOf, quoteOf, tint, trialOf } from './mix'

/** The pictures need at least one piece that was found. */
export function Found({ data, view = trialOf(data), children }: { data: LabTry; view?: LabView; children: (view: LabView) => ReactNode }) {
  if (view.ranked.length > 0) return children(view)
  return (
    <Say warn>
      <b>‘{data.question}’</b>
      <br />이 질문과 이어지는 조각을 하나도 찾지 못했어요. 위에서 다른 질문을 적어 보세요.
    </Say>
  )
}

/** The words of the question, each in its colour, with the parts that are counted. */
export function QuestionWords({ data, parts }: { data: LabTry; parts?: boolean }) {
  return (
    <ul className="lab-words">
      {data.words.map((word, w) => (
        <li key={w}>
          <b className={tint(w)}>{word.text}</b>
          {parts && <small>{word.cut.join(' · ')}</small>}
        </li>
      ))}
    </ul>
  )
}

/** A stretch of the text of a piece; what it has in common with the question has the colour of that word. */
function marked(piece: LabPiece, from: number, to: number): ReactNode {
  const stops = [...new Set([from, piece.head, to, ...piece.marks.flatMap(([start, end]) => [start, end])])].filter((s) => s >= from && s <= to).sort((a, b) => a - b)
  return stops.slice(1).map((end, i) => {
    const start = stops[i]
    const word = piece.marks.find(([a, b]) => a <= start && end <= b)?.[2]
    const text = piece.body.slice(start, end)
    const shown = word === undefined ? text : <mark className={tint(word)}>{text}</mark>
    return start < piece.head ? <b key={start}>{shown}</b> : <span key={start}>{shown}</span>
  })
}
export const PieceText = ({ piece }: { piece: LabPiece }) => <p className="lab-piece">{marked(piece, 0, piece.body.length)}</p>

/** The first places, each with the sentence that has most in common with the question, or with one of `quotes`. */
export function Places({ pieces, title, isNew, quotes = [] }: { pieces: readonly LabPiece[]; title: string; isNew?: boolean; quotes?: readonly string[] }) {
  const quote = (piece: LabPiece): [number, number] => {
    const known = quotes.find((q) => piece.body.includes(q))
    return known ? [piece.body.indexOf(known), piece.body.indexOf(known) + known.length] : quoteOf(piece)
  }
  return (
    <section className={isNew ? 'lab-places lab-places--new' : 'lab-places'}>
      <h2>{title}</h2>
      <ol>
        {pieces.map((piece, i) => (
          <li key={piece.id}>
            <b>{i + 1}등</b>
            <div>
              <b>{nameOf(piece)}</b>
              <p>“{marked(piece, ...quote(piece))}”</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** The pieces that the AI is given, those that are new among them, and those that dropped out. */
export function GivenList({ pieces, was }: { pieces: readonly LabPiece[]; was: readonly LabPiece[] }) {
  const has = (list: readonly LabPiece[], piece: LabPiece) => list.some((p) => p.id === piece.id)
  const gone = was.filter((p) => !has(pieces, p))
  return (
    <ol className="lab-given">
      {pieces.map((piece, i) => (
        <li key={piece.id}>
          <b>{i + 1}</b>
          <span>
            {nameOf(piece)} {was.length > 0 && !has(was, piece) && <span className="lab-tag lab-tag--new">새로 들어옴</span>}
            <small>{linesOf(piece)}</small>
          </span>
        </li>
      ))}
      {gone.map((piece) => (
        <li key={piece.id} className="lab-given-gone">
          <b aria-hidden="true">–</b>
          <span>
            {nameOf(piece)} <span className="lab-tag">빠짐</span>
            <small>{linesOf(piece)}</small>
          </span>
        </li>
      ))}
    </ol>
  )
}
