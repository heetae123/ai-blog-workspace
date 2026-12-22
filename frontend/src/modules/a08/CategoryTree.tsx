import { useMemo, useState } from 'react'
import type { Category, GraphNode } from './api'
import { buildCategoryTree, EDITING_LABEL, nodeTitle, NO_CATEGORY_COLOR, type TreeCat } from './model'

interface Props {
  categories: readonly Category[]
  nodes: readonly GraphNode[]
  selectedId: string | null
  onSelect: (id: string) => void
  colors?: ReadonlyMap<string, string>
}

function PostButton({ n, selectedId, onSelect }: { n: GraphNode; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <li>
      <button type="button" className="a08-tree-post" aria-pressed={n.id === selectedId} onClick={() => onSelect(n.id)}>
        {nodeTitle(n.title)}
      </button>
      <p className="a08-meta">
        {EDITING_LABEL[n.editing_state]} · 관계 {n.degree}개{n.archived ? ' · 보관됨' : ''}
        {n.depth !== null ? ` · ${n.depth === 0 ? '지금 보는 글' : `${n.depth}단계`}` : ''}
      </p>
    </li>
  )
}

function Folder({ cat, selectedId, onSelect, colors }: { cat: TreeCat; selectedId: string | null; onSelect: (id: string) => void; colors?: ReadonlyMap<string, string> }) {
  const [open, setOpen] = useState(true)
  const id = `a08-tree-${cat.id}`
  return (
    <li>
      <button type="button" className="a08-tree-folder" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <span className="a08-tree-caret" aria-hidden="true" />
        <span className="a08-tree-dot" aria-hidden="true" style={{ background: colors?.get(cat.id) ?? NO_CATEGORY_COLOR }} />
        <span className="a08-tree-name">{cat.name}</span>
        <span className="a08-tree-count">{cat.total}</span>
      </button>
      {open && (
        <ul id={id} className="a08-tree-list">
          {cat.children.map((c) => (
            <Folder key={c.id} cat={c} selectedId={selectedId} onSelect={onSelect} colors={colors} />
          ))}
          {cat.posts.map((n) => (
            <PostButton key={n.id} n={n} selectedId={selectedId} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  )
}

/** The posts of the list view, folded by category. */
export function CategoryTree({ categories, nodes, selectedId, onSelect, colors }: Props) {
  const { roots, uncategorized } = useMemo(() => buildCategoryTree(categories, nodes), [categories, nodes])
  return (
    <ul className="a08-tree-list is-root">
      {roots.map((c) => (
        <Folder key={c.id} cat={c} selectedId={selectedId} onSelect={onSelect} colors={colors} />
      ))}
      {uncategorized.length > 0 && (
        <Folder cat={{ id: 'none', name: '분류 없음', children: [], posts: uncategorized, total: uncategorized.length }} selectedId={selectedId} onSelect={onSelect} colors={colors} />
      )}
    </ul>
  )
}
