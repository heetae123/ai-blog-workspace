// The RAG service as the tests of the lab see it: real answers that were recorded from it (testdata/), and marks that
// are made up so that a test knows them.
import { errorBody, loggedInApi, type FakeReply, type Handler } from '../../../../test/harness'
import { ragApi } from '../../fakeRags'
import cut from '../testdata/try-cut.json'
import changed from '../testdata/try-changed.json'
import rain from '../testdata/try-rain-0.json'
import rain100 from '../testdata/try-rain-100.json'
import rain40 from '../testdata/try-rain-40.json'
import start from '../testdata/try-start.json'
import type { LabExam, LabScore, LabTry } from './data'
import { TURNING } from './data'
import { START, type Recipe } from './recipe'

export const OFF: FakeReply = { status: 503, body: errorBody('A13_UNAVAILABLE', '지금은 물어볼 수 없습니다.', { retryable: true }) }

interface TryBody {
  question?: string
  recipe: Recipe
  meaning?: boolean
}
/** The recorded answer that comes nearest to what is asked. */
export function tryFor({ question, recipe }: TryBody): LabTry {
  const found = (() => {
    if (question === TURNING) return recipe.meaning.share === 0 ? rain : recipe.meaning.share === 100 ? rain100 : rain40
    if (recipe.meaning.share > 0 || recipe.pick.variety > 0) return changed
    return recipe.cut.longest < 400 ? cut : start
  })() as LabTry
  return question && question !== TURNING ? { ...found, question } : found
}

/** 80 right with the values in use. Short pieces lose 13, long ones gain 5; nothing else makes a difference. */
export function scoreOf({ cut: { longest } }: Recipe): LabScore {
  return longest < 400 ? { right: 67, first: 52, letters: 644 } : longest > 400 ? { right: 85, first: 67, letters: 3921 } : { right: 80, first: 66, letters: 1811 }
}
export function examFor(recipes: readonly Recipe[]): LabExam {
  const scores = recipes.map(scoreOf)
  const base = scoreOf(START)
  const moved = scores[0].right < base.right ? [{ question: '콩이에게 주면 안 되는 음식은 뭐야?', name: '강아지 콩이 돌보기', sentence: '초콜릿과 포도와 양파는 절대 주지 않는다.', was: 1, is: null }] : []
  return { n_questions: 90, n_texts: 22, base, scores, moved }
}

export const labApi = (extra: Record<string, Handler> = {}): Record<string, Handler> =>
  loggedInApi({
    'GET /ask/conversations': { body: { items: [], next_cursor: null } },
    'POST /ask/lab/try': ({ body }) => ({ body: tryFor(body as TryBody) }),
    'POST /ask/lab/exam': ({ body }) => ({ body: examFor((body as { recipes: Recipe[] }).recipes) }),
    ...ragApi(),
    ...extra,
  })
