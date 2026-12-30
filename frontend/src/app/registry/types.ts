// UI module registration contract (S1, author proposal; AUD-P2-09). Owned by A01.
// Statically imported only: no runtime plugin loading, no dynamic code download.
// frontend/src/app/registry/types.ts must stay textually identical to this file (A01 keeps a test for it).
// Route table and menu/data mapping: MODULE_CONTRACTS.md section 11.
import type { ComponentType } from "react";

export type Role = "ADMIN" | "USER";
export type ModuleId = "a01" | "a02" | "a03" | "a05" | "a06" | "a07" | "a08" | "a09" | "a10" | "a11" | "a13";
// "create" = the one primary button (new post); "main" and "personal" are plain lists; "admin" is collapsible (MODULE_CONTRACTS 11.4).
export type MenuGroup = "create" | "main" | "personal" | "admin";
// A01 maps each key to one icon component; a collapsed sidebar shows the icon with the label as tooltip/aria-label.
export type IconKey =
  | "home" | "new-post" | "recent" | "posts" | "drafts" | "category" | "tag" | "graph"
  | "reference" | "asset" | "github" | "history" | "drive" | "sync"
  | "account" | "jobs" | "logs" | "users" | "health" | "backup" | "settings" | "bell"
  | "ask" | "lab";
// Badge/notification counts are fetched by A01 only, from these fixed sources:
// jobs.* = GET /jobs/summary (active | failed | review_required), notifications.unread = GET /notifications unread_count.
export type BadgeSource = "jobs.active" | "jobs.failed" | "jobs.review" | "notifications.unread";
// "workspace" = sidebar + main (+ right panel); phones get a slim header with the menu button. "bare" = no shell (login, OAuth result).
export type RouteLayout = "workspace" | "bare";
// "authenticated" needs GET /auth/me 200 and one of `roles`; "anonymous" is shown only when logged out (login).
export type RouteAccess = "authenticated" | "anonymous";

export interface MenuEntry {
  group: MenuGroup;
  label: string; // Korean UI text
  order: number; // ascending inside the group; must be unique per group
  icon: IconKey;
  badge?: BadgeSource;
}

// The page pushes data to its panel with WorkspaceContext.rightPanel.setPayload; A01 never inspects it.
export interface RightPanelProps {
  payload: unknown;
  close: () => void;
}
export interface RightPanelRegistration {
  title: string;
  load: () => Promise<{ default: ComponentType<RightPanelProps> }>;
  defaultOpen: boolean; // initial state only; the user's choice per route id is kept in LocalStorage by A01
  openFromPage?: boolean; // true = the page offers its own way to open the panel (WorkspaceContext.rightPanel.setOpen), so A01 shows no generic "<title> 열기" row
}

export interface RouteRegistration {
  id: string; // "<moduleId>.<name>", globally unique
  path: string; // absolute React Router path ("/posts/:postId/edit"), globally unique
  load: () => Promise<{ default: ComponentType }>; // lazy page
  layout: RouteLayout;
  access: RouteAccess;
  roles: readonly [Role, ...Role[]]; // never empty; ignored when access is "anonymous"
  menu?: MenuEntry; // only on layout "workspace" and paths without parameters
  rightPanel?: RightPanelRegistration; // only on layout "workspace"
  ownBar?: boolean; // true = the page draws its own top bar with a menu button (WorkspaceContext.openMenu), so A01 hides its phone header there
  enabled: boolean; // false = not routed and not listed (no placeholder menu for missing features)
}
export interface ModuleRegistration {
  id: ModuleId;
  routes: readonly RouteRegistration[];
}

// Unsaved-change protection (A01-C04). A page registers at most one guard while mounted.
// A01 consults it before route changes, logout, session-expiry redirects and beforeunload.
export interface NavigationGuard {
  dirty: boolean;
  saveDraft: () => Promise<{ ok: boolean; revision?: number }>; // ok only after the server acknowledged the write
  discard: () => void;
}

// Given to every workspace page by A01 (React context; hook name `useWorkspace`).
export interface WorkspaceContext {
  setNavigationGuard: (guard: NavigationGuard | null) => void;
  openMenu: () => void; // opens the menu drawer on phones (used by pages with `ownBar`)
  rightPanel: {
    available: boolean; // the current route registered a panel
    open: boolean;
    setOpen: (open: boolean) => void;
    setPayload: (payload: unknown) => void;
  };
}

export type RegistryIssueCode =
  | "DUPLICATE_MODULE_ID" | "DUPLICATE_ROUTE_ID" | "DUPLICATE_PATH" | "INVALID_ROUTE_ID" | "INVALID_PATH"
  | "MENU_NOT_ALLOWED" | "DUPLICATE_MENU_ORDER" | "PANEL_NOT_ALLOWED";
export interface RegistryIssue {
  code: RegistryIssueCode;
  moduleId: string;
  routeId?: string;
  detail: string;
}
// Implemented by A01 (`validateRegistry`). The app refuses to start (dev: throws, test: fails) on any issue.
export type ValidateRegistry = (modules: readonly ModuleRegistration[]) => readonly RegistryIssue[];

// Authorization is enforced by the backend independently of hidden menus.
