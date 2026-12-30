import type { IconKey } from '../registry/types'

// One inline SVG per IconKey (stroke icons on a 24px grid). Decorative: the menu label is the accessible name.
const PATHS: Record<IconKey, string> = {
  home: 'M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10M10 19.5v-5h4v5',
  'new-post': 'M12 5v14M5 12h14',
  recent: 'M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  posts: 'M6 3.5h9l3 3v14H6zM9 11h6M9 15h6',
  drafts: 'M5 19l1-4L16.5 4.5l3 3L9 18zM14.5 6.5l3 3',
  category: 'M3.5 6.5h6l2 2h9v10h-17z',
  tag: 'M3.5 12.5V4.5h8l9 9-8 8zM8 8.5h.01',
  graph: 'M6 7a2 2 0 1 0 0-.01M18 6a2 2 0 1 0 0-.01M12 18a2 2 0 1 0 0-.01M7.7 8 11 16M16.5 7.5 13 16.3',
  reference: 'M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3zM8 4.5v15',
  asset: 'M4 5.5h16v13H4zM4 15l5-5 4 4 2-2 5 5M15.5 9h.01',
  github: 'M7 4v10M7 18a2 2 0 1 0 0-.01M17 8a2 2 0 1 0 0-.01M17 10c0 4-4 4-10 6',
  history: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4M12 8v4l3 2',
  drive: 'M8 4h8l5 9-4 7H7l-4-7zM8 4l5 9h8M3 13h10l4 7',
  sync: 'M5 11a7 7 0 0 1 12-3.500M19 4v4h-4M19 13a7 7 0 0 1-12 3.500M5 20v-4h4',
  account: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
  jobs: 'M5 6.5h14M5 12h14M5 17.5h9M3.5 6.500h.01M3.5 12h.01M3.5 17.500h.01',
  logs: 'M5 4.5h14v15H5zM8.5 9h7M8.5 12.500h7M8.5 16h4',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.500a3.5 3.5 0 0 1 0 6.500M18 14a6.5 6.5 0 0 1 3.5 6',
  health: 'M3 12h4l2.5-6 4 12 2.5-6H21',
  backup: 'M12 4v10M8 10l4 4 4-4M5 17v3h14v-3',
  bell: 'M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15zM10 20.500a2 2 0 0 0 4 0',
  ask: 'M4 5h16v11.500h-8.500L7 20.500v-4H4zM8.500 9h7M8.500 12.500h4.500',
  lab: 'M9 3.500h6M10 3.500v6L4.800 18.200a1.500 1.500 0 0 0 1.300 2.300h11.800a1.500 1.500 0 0 0 1.300-2.300L14 9.500v-6M7.500 15h9',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 7a2 2 0 1 0 0-.01M9 17a2 2 0 1 0 0-.01',
}

export function Icon({ name }: { name: IconKey }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
    </svg>
  )
}

export function MenuIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  )
}
