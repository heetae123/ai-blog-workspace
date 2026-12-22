import { Link } from 'react-router'
import { useRegistry } from '../../app/shell/contexts'
import { Glyph } from '../../shared/ui/Glyph'
import { SETUP_STEPS, useSetup } from './setup'

const WHERE: readonly [what: string, menu: string, path: string][] = [
  ['분류 · 태그 · 휴지통', '글', '/posts'],
  ['이미지 · 파일', '자료', '/references'],
  ['발행 이력', '발행', '/publish/github'],
  ['작업 현황', '알림·작업', '/notifications'],
  ['Drive 저장 현황', '연결', '/settings/connections'],
  ['비밀번호 · 화면 테마', '설정', '/settings/account'],
]

/** Home of an account without any post: the way to the first published post, and where things are in the menu. */
export function FirstHome() {
  const setup = useSetup()
  const registry = useRegistry()
  const paths = new Set(registry.routes.map((r) => r.path))
  const where = WHERE.filter(([, , path]) => paths.has(path))
  return (
    <div className="page">
      <h1 className="page-title">홈</h1>
      <p className="text page-lead">처음이시네요. 아래 순서대로 하면 첫 글을 GitHub에 발행할 수 있습니다.</p>
      <div className="a01-first">
        <section aria-labelledby="a01-setup-title">
          <h2 id="a01-setup-title" className="a01-h2">
            처음 설정 순서 {setup.at > 0 && <span className="a01-soft">4단계 중 {setup.at}단계</span>}
          </h2>
          <ol className="a01-steps">
            {SETUP_STEPS.map((s, i) => {
              const done = setup.done?.[s.key] === true
              const now = setup.next?.key === s.key
              return (
                <li key={s.key} className={now ? 'is-now' : done ? 'is-done' : undefined} aria-current={now ? 'step' : undefined}>
                  <span className="a01-step-num" aria-hidden="true">
                    {done ? <Glyph name="check" weight={2.6} /> : i + 1}
                  </span>
                  <div className="a01-step-text">
                    <h3>
                      {s.label}
                      {done && <span className="sr-only"> (완료)</span>}
                    </h3>
                    <p className="text">{s.text}</p>
                  </div>
                  {now && (
                    <Link className="btn" to={s.to}>
                      {s.action}
                    </Link>
                  )}
                </li>
              )
            })}
          </ol>
          <div className="a01-write-first">
            <div className="a01-step-text">
              <h3>글부터 써 보고 싶다면</h3>
              <p className="text">연결하지 않아도 글을 쓰고 저장할 수 있습니다.</p>
            </div>
            <div className="actions">
              <Link className="btn btn-quiet" to="/posts/new">
                글 쓰기
              </Link>
              <Link className="btn btn-quiet" to="/posts/import">
                Markdown 파일 가져오기
              </Link>
            </div>
          </div>
        </section>
        <section aria-labelledby="a01-where-title">
          <h2 id="a01-where-title" className="a01-h2">
            어디에 있나요?
          </h2>
          <ul className="a01-lines">
            {where.map(([what, menu, path]) => (
              <li key={path}>
                <span className="a01-line-name a01-soft">{what}</span>
                <Link className="btn btn-link" to={path} aria-label={`${what}: ${menu} 메뉴로`}>
                  {menu}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
