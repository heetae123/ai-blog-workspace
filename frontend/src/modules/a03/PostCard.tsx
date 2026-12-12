import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { formatDateTime } from '../../shared/format'
import type { Category, Post, Tag } from './api'
import { Segments } from './PostMatchText'
import { categoryLabel, EDITING_LABEL, postTitle, publishLabel, syncLabel, tagNames } from './util'

interface Props {
  post: Post
  categories?: readonly Category[]
  tags?: readonly Tag[]
  actions?: ReactNode
}

/** One post as a card (also the mobile layout of a table: no horizontal scroll). */
export function PostCard({ post, categories = [], tags = [], actions }: Props) {
  const sync = syncLabel(post)
  const publish = publishLabel(post)
  const names = tagNames(post.tag_ids, tags)
  const match = post.match
  return (
    <li className="card a03-card">
      <div className="a03-card-head">
        <h3 className="a03-card-title">
          <Link to={`/posts/${post.id}`} className="a03-card-link">
            {match && match.title.length > 0 ? <Segments parts={match.title} /> : postTitle(post)}
          </Link>
        </h3>
        <div className="a03-badges">
          {post.favorite && <span className="badge badge-warn">즐겨찾기</span>}
          {post.archived && <span className="badge badge-muted">보관됨</span>}
          {post.trashed && <span className="badge badge-error">휴지통</span>}
          <span className={`badge ${post.editing_state === 'DRAFT' ? 'badge-warn' : 'badge-ok'}`}>{EDITING_LABEL[post.editing_state]}</span>
        </div>
      </div>
      {match && match.snippet.length > 0 && (
        <p className="text a03-snippet">
          <Segments parts={match.snippet} />
        </p>
      )}
      <p className="hint a03-meta">
        {categoryLabel(post.category_id, categories)}
        {names.length > 0 && <> · 태그 {names.join(', ')}</>}
        {' · '}수정 {formatDateTime(post.updated_at)}
      </p>
      <p className="hint a03-meta">
        <span className={`a03-dot a03-dot-${sync.kind}`} aria-hidden="true" />
        {sync.text}
        {' · '}
        {publish.text}
      </p>
      {actions && <div className="actions a03-card-actions">{actions}</div>}
    </li>
  )
}
