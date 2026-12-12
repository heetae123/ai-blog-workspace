import { Link } from 'react-router'
import { sectionTabsFor } from '../../shared/sections'

/** The tab bar of a menu section (MODULE_CONTRACTS 11.4), drawn by the shell only on the section's tab pages. */
export function SectionTabs({ pathname }: { pathname: string }) {
  const found = sectionTabsFor(pathname)
  if (!found) return null
  const { section, current } = found
  return (
    <nav className="ws-section-tabs" aria-label={`${section.label} 구역`}>
      <ul>
        {section.tabs.map((t) => {
          const isCurrent = t.path === current.path
          return (
            <li key={t.path}>
              <Link to={t.path} className={`ws-section-tab${isCurrent ? ' is-current' : ''}`} aria-current={isCurrent ? 'page' : undefined}>
                {t.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
