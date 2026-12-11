import { Link } from 'react-router'
import { buildMenu } from '../../app/registry/registry'
import { MENU_GROUP_LABEL } from '../../app/registry/validate'
import { useAuth, useRegistry } from '../../app/shell/contexts'
import { EmptyState } from '../../shared/ui/StateViews'
import './a01.css'

/** Workspace start screen: lists the menus of every registered, enabled feature. Shows no counts of its own. */
export default function HomePage() {
  const registry = useRegistry()
  const { account } = useAuth()
  const sections = buildMenu(registry, account.role).map((s) => ({
    ...s,
    items: s.items.filter((i) => i.route.id !== 'a01.home'),
  })).filter((s) => s.items.length > 0)

  return (
    <div className="page">
      <h1 className="page-title">작업 공간</h1>
      <p className="text page-lead">사용할 기능을 선택해 작업을 시작하세요.</p>
      {sections.length === 0 ? (
        <EmptyState title="아직 사용할 수 있는 기능이 없습니다.">기능이 추가되면 이곳에 바로가기가 나타납니다.</EmptyState>
      ) : (
        <div className="home-grid">
          {sections.map((section) => (
            <section key={section.group} className="card" aria-labelledby={`home-${section.group}`}>
              <h2 id={`home-${section.group}`} className="card-title">
                {MENU_GROUP_LABEL[section.group]}
              </h2>
              <ul className="home-links">
                {section.items.map(({ route, menu, path }) => (
                  <li key={route.id}>
                    <Link className="home-link" to={path}>
                      {menu.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
