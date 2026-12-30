// The five parts as the steps of one way.
import type { Go, Stop } from '../Looks'
import { useSeen } from '../seen'
import { saidOf } from './options'
import { PART_NAMES, PARTS, useRecipe, type Part } from './recipe'
import { tunePath } from './views'

/** The five parts, with what was chosen in those that are done. */
export function useStops(): Stop[] {
  const { recipe } = useRecipe()
  const { seen } = useSeen('tune')
  return PARTS.map((part) => ({ name: PART_NAMES[part].title, to: tunePath(part), done: seen.has(`${part}/end`), value: saidOf(recipe, part) }))
}

/** Where the big button of the last small step leads. */
export function afterOf(part: Part): Go {
  const next = PARTS[PARTS.indexOf(part) + 1]
  return next ? { label: `다음: ${PART_NAMES[next].title}`, to: tunePath(next) } : { label: '모두 확인했어요', to: tunePath('end') }
}
