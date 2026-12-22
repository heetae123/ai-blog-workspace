import { useMemo, useState } from 'react'
import type { Category, GraphNode } from './api'
import { buildCategoryTree, nodeTitle, NO_CATEGORY_COLOR, type TreeCat } from './model'

interface Props {
  categories: readonly Category[]
  nodes: readonly GraphNode[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** 좁은 화면: 트리를 접어 둬서 그래프·목록이 먼저 보이게 한다. */
  compact?: boolean
  colors?: ReadonlyMap<string, string>
}

function PostButton({ n, selectedId, onSelect }: { n: GraphNode; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <li>
      <button type="button" className="a08-tree-post" aria-pressed={n.id === selectedId} onClick={() => onSelect(n.id)}>
        <span className="a08-tree-post-title">{nodeTitle(n.title)}</span>
        {n.archived && <span className="a08-tree-tag">보관됨</span>}
      </button>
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

export function CategoryTree({ categories, nodes, selectedId, onSelect, compact = false, colors }: Props) {
  const { roots, uncategorized } = useMemo(() => buildCategoryTree(categories, nodes), [categories, nodes])
  const content = (
    <nav className="a08-tree" aria-label="분류별 글">
      {!compact && <h2 className="a08-tree-title">분류별 글 {nodes.length}개</h2>}
      {nodes.length === 0 ? (
        <p className="hint">표시된 글이 없습니다.</p>
      ) : (
        <ul className="a08-tree-list a08-tree-root">
          {roots.map((c) => (
            <Folder key={c.id} cat={c} selectedId={selectedId} onSelect={onSelect} colors={colors} />
          ))}
          {uncategorized.length > 0 && (
            <Folder cat={{ id: 'none', name: '분류 없음', children: [], posts: uncategorized, total: uncategorized.length }} selectedId={selectedId} onSelect={onSelect} colors={colors} />
          )}
        </ul>
      )}
    </nav>
  )
  return compact ? (
    <details className="a08-tree-fold">
      <summary>분류별 글 보기 ({nodes.length}개)</summary>
      {content}
    </details>
  ) : (
    content
  )
}
