import { NavLink } from 'react-router'

/** "계정" and "외부 연결" are tabs of one settings area (MODULE_CONTRACTS 11.1: connections has no menu entry). */
export function SettingsTabs() {
  return (
    <nav className="tabs" aria-label="설정 구역">
      <NavLink className="tab" to="/settings/account">
        계정
      </NavLink>
      <NavLink className="tab" to="/settings/connections">
        외부 연결
      </NavLink>
    </nav>
  )
}
