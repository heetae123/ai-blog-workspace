import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { Banner } from '../../shared/ui/StateViews'
import { listRepositories, putSettings, type PublishSettings, type PublishSettingsWrite, type Repository } from './api'
import { a07Keys } from './hooks'
import { a07Error, fieldErrors, MODE_SHORT, safeHttpsUrl } from './util'

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const REPO_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/
const BRANCH_RE = /^(?![/.-])(?!.*(\.\.|\/\/|@\{|\.lock(\/|$)))[A-Za-z0-9._/-]+(?<![/.])$/
const DIR_RE = /^$|^(?![/.])(?!.*(\/\/|\/\.))[A-Za-z0-9._/-]+(?<!\/)$/

type Form = PublishSettingsWrite
const MODE_TEXT = { DIRECT: '발행하면 곧바로 브랜치에 커밋합니다.', PR: 'Pull Request를 열고, GitHub에서 병합하면 끝납니다.' } as const
const PLACE_KEYS = ['branch', 'posts_dir', 'assets_dir'] as const

type Errors = Partial<Record<keyof Form, string>>

function validate(f: Form): Errors {
  const e: Errors = {}
  if (!OWNER_RE.test(f.owner)) e.owner = '소유자(계정 또는 조직) 이름을 영문·숫자·하이픈으로 입력해 주세요.'
  if (!REPO_RE.test(f.repo)) e.repo = '저장소 이름을 영문·숫자와 . _ - 로 입력해 주세요.'
  if (f.branch.length > 200 || !BRANCH_RE.test(f.branch)) e.branch = '브랜치 이름을 올바르게 입력해 주세요. (예: main)'
  if (f.posts_dir.length > 200 || !DIR_RE.test(f.posts_dir)) e.posts_dir = '앞뒤에 /를 붙이지 않고, 점(.)으로 시작하는 폴더 없이 입력해 주세요. 비워 두면 저장소 맨 위입니다.'
  if (f.assets_dir === '' || f.assets_dir.length > 200 || !DIR_RE.test(f.assets_dir)) e.assets_dir = '첨부 파일 폴더를 입력해 주세요. 앞뒤에 /를 붙이지 않습니다.'
  if (!e.posts_dir && !e.assets_dir) {
    if (f.assets_dir === f.posts_dir) e.assets_dir = '첨부 파일 폴더는 글 폴더와 달라야 합니다. (예: posts/assets)'
    else if (f.posts_dir !== '' && !f.assets_dir.startsWith(`${f.posts_dir}/`)) e.assets_dir = `첨부 파일 폴더는 글 폴더(${f.posts_dir}) 안쪽이어야 합니다. (예: ${f.posts_dir}/assets)`
  }
  return e
}

function initial(s: PublishSettings): Form {
  const a = s.active
  return a
    ? { owner: a.owner, repo: a.repo, branch: a.branch, posts_dir: a.posts_dir, assets_dir: a.assets_dir, mode: a.mode }
    : { owner: '', repo: '', branch: 'main', posts_dir: 'posts', assets_dir: 'posts/assets', mode: 'DIRECT' }
}

export function SettingsPanel({ settings }: { settings: PublishSettings }) {
  const queryClient = useQueryClient()
  // ERROR is transient (429, 5xx): the next call must stay possible, and its success resets the state (12.4).
  const connected = settings.connection_status === 'CONNECTED' || settings.connection_status === 'ERROR'
  const [form, setForm] = useState<Form>(() => initial(settings))
  const [touched, setTouched] = useState(false)
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [repos, setRepos] = useState<Repository[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [repoError, setRepoError] = useState<string | null>(null)
  const [byHand, setByHand] = useState(false)
  const [placeOpen, setPlaceOpen] = useState(false)

  const errors = validate(form)
  const shown = (k: keyof Form): string | undefined => (touched ? errors[k] : undefined) ?? serverErrors[k]
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    setServerErrors({})
  }

  const loadRepos = async (cursor?: string) => {
    setLoadingRepos(true)
    setRepoError(null)
    try {
      const page = await listRepositories(cursor)
      setRepos((prev) => (cursor && prev ? [...prev, ...page.items] : page.items))
      setNextCursor(page.next_cursor)
    } catch (err) {
      setRepoError(a07Error(err))
    } finally {
      setLoadingRepos(false)
    }
  }

  const pick = (full: string) => {
    const r = repos?.find((x) => `${x.owner}/${x.name}` === full)
    if (!r) return
    setForm((f) => ({ ...f, owner: r.owner, repo: r.name, branch: r.default_branch }))
    setServerErrors({})
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setNotice(null)
    if (Object.keys(errors).length > 0) return
    setBusy(true)
    try {
      const fresh = await putSettings({ ...form, profile: 'GITHUB_REPOSITORY_VIEW' })
      queryClient.setQueryData(a07Keys.settings, fresh)
      await queryClient.invalidateQueries({ queryKey: a07Keys.root })
      setNotice({ kind: 'success', text: '발행 대상을 저장했습니다. 저장소 접근과 쓰기 권한을 확인했습니다.' })
    } catch (err) {
      const fe = fieldErrors(err)
      setServerErrors(fe)
      setNotice({ kind: 'error', text: a07Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const active = settings.active
  const link = safeHttpsUrl(active?.html_url)
  const selected = repos?.find((r) => r.owner === form.owner && r.name === form.repo)
  const field = (id: string, label: string, key: keyof Form, hint?: string, placeholder?: string) => {
    const err = shown(key)
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="text"
          value={form[key] as string}
          disabled={busy}
          placeholder={placeholder}
          aria-invalid={err ? true : undefined}
          aria-describedby={(err ?? hint) ? `${id}-help` : undefined}
          autoComplete="off"
          onChange={(e) => set(key, e.target.value as never)}
        />
        {(err ?? hint) && (
          <p id={`${id}-help`} className={err ? 'field-error' : 'hint'}>
            {err ?? hint}
          </p>
        )}
      </div>
    )
  }

  // With the repository list loaded the two name fields are only needed for a repository that is not on it.
  const showNames = repos === null || byHand || Boolean(shown('owner') || shown('repo')) || (form.repo !== '' && !selected)
  const showPlace = placeOpen || PLACE_KEYS.some((k) => Boolean(shown(k)))

  return (
    <section className="a07-settings" aria-labelledby="a07-settings-title">
      <h2 id="a07-settings-title" className="a07-h2">
        어느 저장소에 올릴까요?
      </h2>
      <p className="hint">GitHub에 이미 있는 저장소만 쓸 수 있습니다. 새 저장소는 만들지 않습니다.</p>
      {active && (
        <p className="hint a07-wrap">
          지금 발행하는 곳:{' '}
          {link ? (
            <a href={link} target="_blank" rel="noreferrer noopener">
              {active.owner}/{active.repo}@{active.branch}
            </a>
          ) : (
            `${active.owner}/${active.repo}@${active.branch}`
          )}{' '}
          · {active.private === null ? '공개 여부 알 수 없음' : active.private ? '비공개 저장소' : '공개 저장소'} · {MODE_SHORT[active.mode]} · 권한 확인 {formatDateTime(active.verified_at)}
        </p>
      )}
      {settings.past.length > 0 && (
        <p className="hint a07-wrap">
          이전에 쓴 저장소: {settings.past.map((d) => `${d.owner}/${d.repo}@${d.branch}`).join(', ')}. 이미 발행한 글은 그곳에 그대로 남습니다.
        </p>
      )}
      <form className="form a07-form" onSubmit={(e) => void submit(e)} noValidate>
        {connected && (
          <div className="field">
            {repos === null ? (
              <button type="button" className="btn btn-quiet a07-load" disabled={loadingRepos} onClick={() => void loadRepos()}>
                {loadingRepos ? '불러오는 중…' : '저장소 목록 불러오기'}
              </button>
            ) : (
              <>
                <label htmlFor="a07-repo-pick">내 저장소에서 고르기</label>
                <select id="a07-repo-pick" value={selected ? `${selected.owner}/${selected.name}` : ''} disabled={busy} onChange={(e) => pick(e.target.value)}>
                  <option value="">저장소를 골라 주세요</option>
                  {repos.map((r) => (
                    <option key={`${r.owner}/${r.name}`} value={`${r.owner}/${r.name}`}>
                      {r.owner}/{r.name}
                      {r.private ? ' (비공개)' : ''}
                      {r.can_push ? '' : ' (쓰기 권한 없음)'}
                    </option>
                  ))}
                </select>
                <div className="actions">
                  {nextCursor && (
                    <button type="button" className="btn btn-quiet" disabled={loadingRepos} onClick={() => void loadRepos(nextCursor)}>
                      {loadingRepos ? '불러오는 중…' : '저장소 더 보기'}
                    </button>
                  )}
                  {!showNames && (
                    <button type="button" className="btn btn-link a07-by-hand" onClick={() => setByHand(true)}>
                      목록에 없으면 직접 입력
                    </button>
                  )}
                </div>
              </>
            )}
            {repoError && (
              <p className="field-error" role="alert">
                {repoError} 이름을 직접 입력해도 됩니다.
              </p>
            )}
            {selected && !selected.can_push && <p className="field-error">이 저장소에는 글을 올릴 권한(쓰기)이 없어 저장할 수 없습니다.</p>}
          </div>
        )}
        {showNames && (
          <div className="a07-names">
            {field('a07-owner', '소유자(계정 또는 조직)', 'owner', undefined, '예: my-account')}
            {field('a07-repo', '저장소 이름', 'repo', undefined, '예: my-blog')}
          </div>
        )}
        <fieldset className="a07-modes">
          <legend>반영 방식</legend>
          {(['DIRECT', 'PR'] as const).map((m) => (
            <label key={m} className="a07-mode">
              <input type="radio" name="a07-mode" checked={form.mode === m} disabled={busy} onChange={() => set('mode', m)} />
              <span>
                <strong>{MODE_SHORT[m]}</strong>
                <span className="hint">{MODE_TEXT[m]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <details className="a07-fold a07-place" open={showPlace} onToggle={(e) => setPlaceOpen(e.currentTarget.open)}>
          <summary>
            <span className="a07-fold-name">
              <strong>브랜치와 폴더</strong>
              <span className="hint a07-wrap">
                {form.branch || '브랜치 없음'}, {form.posts_dir || '저장소 맨 위'}, {form.assets_dir || '첨부 폴더 없음'}
              </span>
            </span>
            <span className="a07-fold-act">{showPlace ? '접기' : '바꾸기'}</span>
          </summary>
          <div className="a07-place-body">
            {field('a07-branch', '브랜치', 'branch', '이 브랜치에 글을 올립니다. 강제로 덮어쓰지 않습니다.')}
            {field('a07-posts-dir', '글 폴더', 'posts_dir', '글 파일(.md)이 놓일 폴더입니다. 비워 두면 저장소 맨 위입니다. 파일 이름은 글 주소(slug).md입니다.')}
            {field('a07-assets-dir', '첨부 파일 폴더', 'assets_dir', '글 폴더 안쪽이어야 합니다. 예: posts/assets')}
            <p className="hint">
              글 파일 맨 위(front matter)에는 다음 항목이 정해진 순서로 자동 기록됩니다: 제목, 주소(slug), 글 ID, 저장 번호, 분류, 태그, 만든 시각, 수정 시각. 항목은 바꿀 수 없습니다.
            </p>
          </div>
        </details>
        {notice && (
          <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
            {notice.text}
          </Banner>
        )}
        <button type="submit" className="btn btn-block" disabled={busy || !connected}>
          {busy ? '확인하며 저장하는 중…' : '발행 대상 저장'}
        </button>
        {!connected && <p className="hint">GitHub를 연결해야 저장할 수 있습니다.</p>}
      </form>
    </section>
  )
}
