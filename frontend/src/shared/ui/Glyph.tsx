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
  edit: 'M5 19l1-4L16.500 4.500l3 3L9 18zM14.500 6.500l3 3',
  trash: 'M4 7h16M9.500 7V4.500h5V7M6.500 7l.8 12.500h9.400L17.500 7M10 11v5M14 11v5',
  file: 'M6 3.500h9l3 3v14H6zM9 11h6M9 15h6',
  logout: 'M14 4.500H5v15h9M10 12h10M16 8l4 4-4 4',
} as const

export type GlyphName = keyof typeof PATHS

export function Glyph({ name, size = 18, weight }: { name: GlyphName; size?: number; weight?: number }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={weight ?? (name === 'more' ? 3 : 1.9)} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  )
}
