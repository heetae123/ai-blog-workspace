// Small line icons for buttons and states (24px grid). Decorative: the button's text or aria-label is the accessible name.
const PATHS = {
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  close: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  'chevron-down': 'M7 10l5 5 5-5',
  'chevron-right': 'M10 7l5 5-5 5',
  'chevron-left': 'M14 7l-5 5 5 5',
  edit: 'M5 19l1-4L16.500 4.500l3 3L9 18zM14.500 6.500l3 3',
  trash: 'M4 7h16M9.500 7V4.500h5V7M6.500 7l.8 12.500h9.400L17.500 7M10 11v5M14 11v5',
  file: 'M6 3.500h9l3 3v14H6zM9 11h6M9 15h6',
  logout: 'M14 4.500H5v15h9M10 12h10M16 8l4 4-4 4',
  back: 'M19 12H5M11 6l-6 6 6 6',
  ring: 'M12 18.500a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13z',
  warn: 'M12 4.500l8.500 15h-17zM12 10v4.500M12 17h.01',
  sync: 'M5 11a7 7 0 0 1 12-3.500M19 4v4h-4M19 13a7 7 0 0 1-12 3.500M5 20v-4h4',
  star: 'M12 4l2.500 5.200 5.700.8-4.100 4 1 5.700-5.100-2.700-5.100 2.700 1-5.700-4.100-4 5.700-.8z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  ask: 'M4 5h16v11.500h-8.500L7 20.500v-4H4zM8.500 9h7M8.500 12.500h4.500',
} as const

export type GlyphName = keyof typeof PATHS

export function Glyph({ name, size = 18, weight }: { name: GlyphName; size?: number; weight?: number }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={weight ?? (name === 'more' ? 3 : 1.9)} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  )
}
