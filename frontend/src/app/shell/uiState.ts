// Per-account UI state kept in LocalStorage (A01-10). Never holds post bodies, passwords or tokens.
export const PANEL_MIN = 240
export const PANEL_MAX = 560
export const PANEL_STEP = 40
export const PANEL_DEFAULT = 320

export interface PanelState {
  open: boolean
  width: number
}
export interface UiState {
  sidebarCollapsed: boolean
  collapsedGroups: Record<string, boolean>
  panels: Record<string, PanelState>
}

export const DEFAULT_UI_STATE: UiState = { sidebarCollapsed: false, collapsedGroups: {}, panels: {} }

export const uiStateKey = (accountId: string) => `aibw.ui.v1.${accountId}`

export function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT
  return Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(width)))
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Invalid or missing values fall back to defaults instead of failing. */
export function parseUiState(raw: string | null): UiState {
  if (!raw) return DEFAULT_UI_STATE
  try {
    const v: unknown = JSON.parse(raw)
    if (!isRecord(v)) return DEFAULT_UI_STATE
    const collapsedGroups: Record<string, boolean> = {}
    if (isRecord(v.collapsedGroups)) {
      for (const [k, val] of Object.entries(v.collapsedGroups)) if (typeof val === 'boolean') collapsedGroups[k] = val
    }
    const panels: Record<string, PanelState> = {}
    if (isRecord(v.panels)) {
      for (const [k, val] of Object.entries(v.panels)) {
        if (isRecord(val) && typeof val.open === 'boolean') {
          panels[k] = { open: val.open, width: clampPanelWidth(typeof val.width === 'number' ? val.width : PANEL_DEFAULT) }
        }
      }
    }
    return { sidebarCollapsed: v.sidebarCollapsed === true, collapsedGroups, panels }
  } catch {
    return DEFAULT_UI_STATE
  }
}

export function loadUiState(accountId: string): UiState {
  try {
    return parseUiState(window.localStorage.getItem(uiStateKey(accountId)))
  } catch {
    return DEFAULT_UI_STATE
  }
}

export function saveUiState(accountId: string, state: UiState): void {
  try {
    window.localStorage.setItem(uiStateKey(accountId), JSON.stringify(state))
  } catch {
    // Storage may be blocked or full; the UI still works for this session.
  }
}

/** Only "admin" has a heading and starts collapsed; an explicit toggle is remembered per account. */
export function isGroupCollapsed(group: string, collapsedGroups: Record<string, boolean>): boolean {
  return collapsedGroups[group] ?? group === 'admin'
}
