// Proposal only; validate in A00 before adopting. No runtime plugin loading.
import type { ComponentType } from "react";
export type Role = "ADMIN" | "USER";
export type MenuGroup = "home" | "learning" | "assets" | "publish" | "storage" | "system";
export interface RouteRegistration {
  id: string; path: string; load: () => Promise<{default: ComponentType}>;
  roles: readonly Role[]; menu?: {group: MenuGroup; label: string; order: number};
  rightPanel?: ComponentType; enabled: boolean;
}
export interface ModuleRegistration { id: string; routes: readonly RouteRegistration[]; }
export interface NavigationGuard { dirty: boolean; saveDraft: () => Promise<{ok: boolean; revision?: number}>; discard: () => void; }
// Registry is statically imported, owned by A01. Reject duplicate IDs/routes.
// Authorization is enforced by backend independently of hidden menus.
