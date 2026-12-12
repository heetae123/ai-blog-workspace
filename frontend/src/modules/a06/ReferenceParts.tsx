import { Link } from 'react-router'
import type { Reference } from './api'
import { EXTERNAL_REL, REFERENCE_TYPE_LABEL } from './util'

/** The place a reference points to. External links open only with noopener/noreferrer/nofollow (15.6). */
export function ReferenceTarget({ reference }: { reference: Reference }) {
  if (reference.type === 'FILE' && reference.asset_id) {
    return (
      <Link to={`/assets/${reference.asset_id}`} className="a06-wrap">
        보관함의 파일 열기
      </Link>
    )
  }
  if (reference.url) {
    return (
      <a href={reference.url} target="_blank" rel={EXTERNAL_REL} className="a06-wrap">
        {reference.url}
      </a>
    )
  }
  return <span className="hint">대상 정보가 없습니다.</span>
}

export function ReferenceTypeBadge({ type }: { type: Reference['type'] }) {
  return <span className="badge badge-muted">{REFERENCE_TYPE_LABEL[type]}</span>
}
