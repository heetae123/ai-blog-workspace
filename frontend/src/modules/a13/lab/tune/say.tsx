import type { ReactNode } from 'react'
import { START, type Recipe } from './recipe'

/** What the change is good for and what it costs; the marks of the exam say how much. */
export function sayOf(recipe: Recipe): ReactNode {
  const { cut } = recipe
  if (cut.longest < START.cut.longest) return <><b>짧으면</b> 딱 맞는 문장만 집어낼 수 있어요. 대신 앞뒤 이야기가 빠져서, 정답을 놓치기 쉬워요.</>
  if (cut.longest > START.cut.longest) return <><b>길면</b> 앞뒤 이야기가 함께 와요. 대신 AI가 읽을 글이 늘고, 상관없는 말도 섞여요.</>
  if (cut.where === 'heading') return <><b>소제목마다</b> 자르면 다른 이야기와 덜 섞여요. 소제목이 없는 글은 거의 그대로예요.</>
  if (cut.where === 'fixed') return <><b>글자 수로</b> 자르면 길이가 고르지만, 문장이 가운데에서 끊길 수 있어요.</>
  if (cut.overlap > START.cut.overlap) return <><b>많이 겹치면</b> 이야기가 덜 끊기지만, 같은 문장을 여러 번 담게 돼요.</>
  if (cut.overlap < START.cut.overlap) return <><b>겹치지 않으면</b> 같은 문장을 두 번 담지 않지만, 두 조각에 걸친 이야기가 끊겨요.</>
  return <><b>기본 값</b>이에요. 다른 카드를 눌러 조각이 어떻게 달라지는지 보세요.</>
}
