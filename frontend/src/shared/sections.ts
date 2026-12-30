/**
 * Section tabs (MODULE_CONTRACTS 11.4). One menu entry opens a section; the section's other screens are tabs that the
 * shell draws above the page. This file is the single list of those tabs: the shell uses it for the tab bar and to
 * keep the section's menu entry current on its tab pages.
 */
export interface SectionTab {
  path: string
  label: string
}

export interface Section {
  /** The menu entry's path: the first tab. */
  menuPath: string
  /** Accessible name of the tab bar. */
  label: string
  tabs: readonly SectionTab[]
}

export const SECTIONS: readonly Section[] = [
  {
    menuPath: '/posts',
    label: '글',
    tabs: [
      { path: '/posts', label: '전체' },
      { path: '/posts/drafts', label: '작성 중' },
      { path: '/categories', label: '분류' },
      { path: '/tags', label: '태그' },
      { path: '/posts/trash', label: '휴지통' },
    ],
  },
  {
    menuPath: '/references',
    label: '자료',
    tabs: [
      { path: '/references', label: '참고 자료' },
      { path: '/assets', label: '이미지·파일' },
    ],
  },
  {
    menuPath: '/publish/github',
    label: '발행',
    tabs: [
      { path: '/publish/github', label: '발행하기' },
      { path: '/publish/history', label: '발행 이력' },
    ],
  },
  {
    menuPath: '/notifications',
    label: '알림·작업',
    tabs: [
      { path: '/notifications', label: '알림' },
      { path: '/jobs', label: '작업 현황' },
    ],
  },
  {
    menuPath: '/settings/connections',
    label: '연결',
    tabs: [
      { path: '/settings/connections', label: 'Google·GitHub 연결' },
      { path: '/storage/drive', label: 'Drive 저장' },
      { path: '/storage/sync', label: '저장 현황' },
    ],
  },
]

/** What else is behind a menu entry, shown under its name in the phone menu. Sections name their other tabs. */
export function menuHint(menuPath: string): string | null {
  if (menuPath === '/graph') return '글과 글의 관계'
  if (menuPath === '/ask') return '내 글에서 답 찾기'
  if (menuPath === '/lab') return '답하는 방법 만들고 고르기'
  if (menuPath === '/settings/account') return '화면, 비밀번호'
  const section = SECTIONS.find((s) => s.menuPath === menuPath)
  if (!section) return null
  return section.tabs
    .map((t) => t.label)
    .filter((l) => l !== '전체')
    .join(', ')
}

function clean(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

/** The section whose tab is exactly this path (the tab bar shows only there), with the current tab. */
export function sectionTabsFor(pathname: string): { section: Section; current: SectionTab } | null {
  const p = clean(pathname)
  for (const section of SECTIONS) {
    const current = section.tabs.find((t) => t.path === p)
    if (current) return { section, current }
  }
  return null
}

/**
 * The menu path a page belongs to through its section: a tab path or anything below one (/jobs/12 → /notifications).
 * The longest matching tab wins, so /posts/drafts is the 작성 중 tab and not "/posts" + something. Null outside sections.
 */
export function sectionMenuPath(pathname: string): string | null {
  const p = clean(pathname)
  let best: { len: number; menuPath: string } | null = null
  for (const section of SECTIONS) {
    for (const t of section.tabs) {
      if ((p === t.path || p.startsWith(`${t.path}/`)) && (best === null || t.path.length > best.len)) {
        best = { len: t.path.length, menuPath: section.menuPath }
      }
    }
  }
  return best?.menuPath ?? null
}
