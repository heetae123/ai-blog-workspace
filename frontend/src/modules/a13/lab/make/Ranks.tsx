// The first places while the weight between words and meaning is moved: the browser puts them in order by itself.
import type { LabView } from '../tune/data'
import { mixedOf, nameOf, ranksAt } from '../tune/mix'

const SHOWN = 4

export function Ranks({ view, share }: { view: LabView; share: number }) {
  const { pool } = view
  const points = (value: number) => Math.round(value * 100)
  const places = ranksAt(pool, share)
  return (
    <div className="lab-ranks">
      <p className="lab-legend">
        <span className="lab-g0">■ 똑같은 낱말로 얻은 점수</span> <span className="lab-g1">■ 비슷한 뜻으로 얻은 점수</span>
      </p>
      <ol>
        {places.slice(0, SHOWN).map((at, i) => {
          const piece = pool[at]
          const all = mixedOf(piece, share)
          const words = (1 - share / 100) * (piece.words ?? 0)
          return (
            <li key={piece.id} className={i === 0 ? 'lab-rank lab-rank--first' : 'lab-rank'}>
              <b>{i + 1}등</b>
              <div>
                <p>
                  <b>{nameOf(piece)}</b>
                  <span className="lab-nums">{points(all)}점</span>
                </p>
                <p className="lab-rank-start">“{piece.start}…”</p>
                <div className="lab-meter" aria-hidden="true">
                  <i className="lab-g0" style={{ width: `${words * 100}%` }} />
                  <i className="lab-g1" style={{ width: `${Math.max(0, all - words) * 100}%` }} />
                </div>
              </div>
            </li>
          )
        })}
      </ol>
      {places.length === 0 ? (
        <p className="lab-quiet">{share === 0 ? '질문과 똑같은 낱말이 있는 조각이 없어요. 오른쪽으로 밀면 뜻이 비슷한 조각을 찾아요.' : '이 질문과 닮은 조각이 하나도 없어요. 다른 질문으로 바꿔 보세요.'}</p>
      ) : (
        places.length < Math.min(SHOWN, pool.length) && <p className="lab-small">나머지 조각은 모두 0점이에요.</p>
      )}
    </div>
  )
}
