// What a RAG does, as rows of a table, and its marks.
import { useMarks } from '../tune/data'
import { fullOf } from '../tune/options'
import { changesOf, PART_NAMES, PARTS, type Part, type Recipe } from '../tune/recipe'

const EASY: readonly Part[] = ['cut', 'meaning', 'pick']
/** As the three questions call them. */
const EASY_NAMES: Partial<Record<Part, string>> = { meaning: '중요하게 볼 것', pick: 'AI가 읽을 조각' }

/** `all`: every part; otherwise the three that everybody chooses, and what else is not as in the basic RAG. */
export function Values({ recipe, all }: { recipe: Recipe; all?: boolean }) {
  const parts = PARTS.filter((part) => all || EASY.includes(part) || changesOf(recipe).some((k) => k.part === part))
  return parts.map((part) => (
    <tr key={part}>
      <th scope="row">{(!all && EASY_NAMES[part]) || PART_NAMES[part].title}</th>
      <td>
        <b>{fullOf(recipe, part)}</b>
      </td>
    </tr>
  ))
}

/** How many of the questions with a known answer it finds. */
export function MarkRow({ recipe }: { recipe: Recipe }) {
  const { exam, scores, isError, retry } = useMarks([recipe])
  const [mark] = scores
  return (
    <tr>
      <th scope="row">시험 결과</th>
      <td aria-live="polite">
        {isError ? (
          <>
            채점하지 못했어요.{' '}
            <button type="button" className="lab-link-button" onClick={retry}>
              다시 하기
            </button>
          </>
        ) : exam && mark ? (
          <b>
            {exam.n_questions}문제 중 {mark.right}개 맞힘
          </b>
        ) : (
          <span role="status">문제 90개를 풀어 보는 중…</span>
        )}
      </td>
    </tr>
  )
}
