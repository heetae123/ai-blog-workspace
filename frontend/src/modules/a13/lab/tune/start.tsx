// Before the five parts: what will come, one line each.
import { Link } from 'react-router'
import { useTitle } from '../hooks'
import { useSeen } from '../seen'
import { useTry } from './data'
import { Source } from './parts'
import { changesOf, PART_NAMES, PARTS, useRecipe } from './recipe'
import { useStops } from './stops'
import { tunePath } from './views'

export function Start() {
  const { recipe, reset } = useRecipe()
  const { forget } = useSeen('tune')
  const stops = useStops()
  // The pictures of the first step are ready when the button is pressed.
  const { data } = useTry(recipe)
  const title = useTitle('tune')
  const open = PARTS.find((_, i) => !stops[i].done)
  const isBegun = stops.some((s) => s.done) || changesOf(recipe).length > 0
  return (
    <div className="page lab lab-alone">
      <div className="lab-start-page">
        <Link className="lab-up" to="/lab">
          ‹ RAG 실험실
        </Link>
        <h1 ref={title} tabIndex={-1}>
          질문 하나가 답이 되기까지 <br className="lab-wide-only" />
          다섯 단계를 하나씩 확인해요
        </h1>
        <p className="lab-sub">한 화면에 하나만 나와요. 잘 모르겠으면 그대로 두고 다음을 누르면 됩니다.</p>
        <ol className="lab-parts-list">
          {PARTS.map((part, i) => (
            <li key={part} className={stops[i].done ? 'lab-parts-done' : undefined}>
              <Link to={tunePath(part)}>
                <span className="lab-rail-no">
                  {stops[i].done ? <span aria-hidden="true">✓</span> : i + 1}
                </span>
                <b>{PART_NAMES[part].title}</b>
                <span>
                  {stops[i].done && <span className="sr-only">확인함, </span>}
                  {stops[i].done ? stops[i].value : PART_NAMES[part].sub}
                </span>
              </Link>
            </li>
          ))}
        </ol>
        <Link className="lab-button" data-lab-next to={open ? tunePath(open) : tunePath('end')}>
          {!isBegun ? '시작하기' : open ? `이어서 하기: ${PART_NAMES[open].title}` : '모두 확인한 화면 열기'}
        </Link>
        <p className="lab-start-more">
          {isBegun && (
            <button
              type="button"
              className="lab-link-button"
              onClick={() => {
                reset()
                forget()
              }}
            >
              처음부터 다시
            </button>
          )}
          <Link className="lab-more" to="/lab/learn">
            신경망은 어떻게 배우나요? ›
          </Link>
        </p>
        {data && <Source data={data} />}
      </div>
    </div>
  )
}
