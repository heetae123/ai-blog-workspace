import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { formatDateTime, formatShortDate } from '../../shared/format'
import { Glyph } from '../../shared/ui/Glyph'
import { MenuButton } from '../../shared/ui/MenuButton'
import { Status } from '../../shared/ui/Status'
import type { Category, Post, Tag } from './api'
import { useNextStep } from './hooks'
import { Segments } from './PostMatchText'
import { categoryLabel, EDITING_LABEL, postTitle, publishLabel, syncLabel, tagNames } from './util'

export function EditingStatus({ post }: { post: Pick<Post, 'editing_state'> }) {
  return <Status kind={post.editing_state === 'DRAFT' ? 'now' : 'ok'}>{EDITING_LABEL[post.editing_state]}</Status>
}

export function SyncStatus({ post, full }: { post: Pick<Post, 'revision' | 'synced_revision'>; full?: boolean }) {
  const sync = syncLabel(post)
  return (
    <Status kind={sync.kind} title={sync.text}>
      {full ? (
        sync.text
      ) : (
        <>
          <span className="sr-only">Drive </span>
          {sync.short}
        </>
      )}
    </Status>
  )
}

export function PublishStatus({ post }: { post: Pick<Post, 'revision' | 'published_revision'> }) {
  const publish = publishLabel(post)
  return (
    <Status kind={publish.kind} title={publish.text}>
      {publish.short}
    </Status>
  )
}

/** The one button of a row: what to do next with this post. */
export function NextStepLink({ post }: { post: Post }) {
  const next = useNextStep()(post)
  return (
    <Link className="btn btn-next" to={next.to} aria-label={`${next.label}, ${postTitle(post)}`}>
      {next.label}
    </Link>
  )
}

function When({ value, prefix }: { value: string | null; prefix: string }) {
  return (
    <time className="a03-when" dateTime={value ?? undefined} title={formatDateTime(value)}>
      <span className="sr-only">{prefix} </span>
      {formatShortDate(value)}
    </time>
  )
}

interface Props {
  post: Post
  categories: readonly Category[]
  tags: readonly Tag[]
}

function Title({ post, categories, tags }: Props) {
  const names = tagNames(post.tag_ids, tags)
  const match = post.match
  return (
    <div className="a03-main">
      <h2 className="a03-row-title">
        {post.favorite && (
          <span className="a03-fav-mark" title="즐겨찾기">
            <Glyph name="star" size={16} />
          </span>
        )}
        <Link to={`/posts/${post.id}`}>{match && match.title.length > 0 ? <Segments parts={match.title} /> : postTitle(post)}</Link>
        {post.archived && <span className="badge badge-muted">보관됨</span>}
      </h2>
      {match && match.snippet.length > 0 && (
        <p className="text a03-snippet">
          <Segments parts={match.snippet} />
        </p>
      )}
      <p className="hint a03-meta">
        {categoryLabel(post.category_id, categories)}
        {names.length > 0 && <> · 태그 {names.join(', ')}</>}
      </p>
    </div>
  )
}

interface RowProps extends Props {
  busy: boolean
  onFavorite: () => void
  onOpen: () => void
  onTrash: () => void
}

/** Room for the row's three menu items; less than that below the button and the menu opens upwards. */
const MENU_ROOM = 230

/** One post: a table-like row on wide screens, a stacked block on narrow ones (never a sideways scroll). */
export function PostRow({ post, categories, tags, busy, onFavorite, onOpen, onTrash }: RowProps) {
  const title = postTitle(post)
  const favorite = post.favorite ? '즐겨찾기 해제' : '즐겨찾기'
  return (
    <li className="a03-item">
      <button type="button" className={`a03-star${post.favorite ? ' is-on' : ''}`} aria-pressed={post.favorite} aria-label={`즐겨찾기 ${title}`} title={favorite} disabled={busy} onClick={onFavorite}>
        <Glyph name="star" size={20} />
      </button>
      <Title post={post} categories={categories} tags={tags} />
      <When value={post.updated_at} prefix="수정" />
      <div className={`a03-states${post.editing_state === 'DRAFT' ? ' is-draft' : ''}`}>
        <EditingStatus post={post} />
        <SyncStatus post={post} />
        <PublishStatus post={post} />
      </div>
      <NextStepLink post={post} />
      <MenuButton label={`더 보기 ${title}`} className="a03-row-more" opensUp={(b) => window.innerHeight - b.getBoundingClientRect().bottom < MENU_ROOM}>
        {(menu) => (
          <>
            <button {...menu.item(onOpen)}>
              <Glyph name="file" />
              자세히
            </button>
            <button {...menu.item(onFavorite, busy)}>
              <Glyph name="star" />
              {favorite}
            </button>
            <button {...menu.item(onTrash, busy)}>
              <Glyph name="trash" />
              휴지통으로 이동
            </button>
          </>
        )}
      </MenuButton>
    </li>
  )
}

/** One post in the trash: it can only be restored or deleted for good. */
export function TrashRow({ post, categories, tags, actions }: Props & { actions: ReactNode }) {
  return (
    <li className="a03-item a03-item--trash">
      <Title post={post} categories={categories} tags={tags} />
      <When value={post.trashed_at} prefix="휴지통으로 옮긴 날" />
      <div className="actions a03-row-actions">{actions}</div>
    </li>
  )
}
