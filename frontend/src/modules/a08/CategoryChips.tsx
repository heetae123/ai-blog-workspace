import type { Category, GraphNode } from './api'
import { NO_CATEGORY_COLOR } from './model'

interface Props {
  categories: readonly Category[]
  /** Every post of the whole view when it is known: the numbers on the chips. */
  nodes: readonly GraphNode[] | null
  total: number | null
  selectedId: string | null
  colors: ReadonlyMap<string, string>
  onSelect: (id: string | null) => void
}

/** Shows only the posts of one category; a category with subcategories offers them in a second row. */
export function CategoryChips({ categories, nodes, total, selectedId, colors, onSelect }: Props) {
  const known = new Set(categories.map((c) => c.id))
  const rootOf = (id: string | null): string | null => {
    const c = categories.find((x) => x.id === id)
    return c ? (c.parent_id && known.has(c.parent_id) ? c.parent_id : c.id) : null
  }
  const count = (match: (n: GraphNode) => boolean) => (nodes ? nodes.filter(match).length : null)
  const roots = categories.filter((c) => !c.parent_id || !known.has(c.parent_id))
  const root = rootOf(selectedId)
  const children = categories.filter((c) => root !== null && c.parent_id === root)
  if (roots.length === 0) return null

  const chip = (key: string, name: string, n: number | null, on: boolean, id: string | null, color?: string) => (
    <button key={key} type="button" className="a08-chip" aria-pressed={on} onClick={() => onSelect(id)}>
      {color && <i aria-hidden="true" style={{ background: color }} />}
      {n === null ? name : `${name} ${n}`}
    </button>
  )
  return (
    <div className="a08-chips-box">
      <div className="a08-chips" role="group" aria-label="분류 고르기">
        {chip('all', '모든 글', total, selectedId === null, null)}
        {roots.map((c) => ({ c, n: count((x) => rootOf(x.category_id) === c.id) })).filter(({ c, n }) => n !== 0 || c.id === root).map(({ c, n }) => chip(c.id, c.name, n, c.id === root, c.id, colors.get(c.id) ?? NO_CATEGORY_COLOR))}
      </div>
      {root && children.length > 0 && (
        <div className="a08-chips is-sub" role="group" aria-label="소분류 고르기">
          {chip('whole', `${categories.find((c) => c.id === root)?.name ?? ''} 전체`, null, selectedId === root, root)}
          {children.map((c) => chip(c.id, c.name, count((x) => x.category_id === c.id), selectedId === c.id, c.id))}
        </div>
      )}
    </div>
  )
}
