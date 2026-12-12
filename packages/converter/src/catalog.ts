/** Node/mark catalog constants (MODULE_CONTRACTS.md 9.1). */
import type { MarkType } from "./types.js";

export const BLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "callout",
  "codeBlock",
  "horizontalRule",
  "image",
  "attachment",
  "table",
  "mathBlock",
  "mermaid",
  "unsupportedBlock",
]);

export const INLINE_TYPES: ReadonlySet<string> = new Set(["text", "hardBreak", "mathInline"]);

export const ALL_NODE_TYPES: ReadonlySet<string> = new Set([
  "doc",
  "listItem",
  "taskItem",
  "tableRow",
  "tableHeader",
  "tableCell",
  ...BLOCK_TYPES,
  ...INLINE_TYPES,
]);

/** Normalized mark order (outermost first). */
export const MARK_ORDER: readonly MarkType[] = [
  "link",
  "bold",
  "italic",
  "strike",
  "underline",
  "code",
];
export const MARK_TYPES: ReadonlySet<string> = new Set(MARK_ORDER);

export const CALLOUT_KINDS = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] as const;
export const TABLE_ALIGNS = ["left", "center", "right"] as const;

export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const LANGUAGE_RE = /^[A-Za-z0-9_+#.-]{1,32}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** Link targets: http:, https:, mailto: and in-document `#...` only. */
export function isAllowedHref(href: unknown): href is string {
  if (typeof href !== "string" || href.length === 0 || href.length > 4096) return false;
  if (CONTROL_RE.test(href) || /\s/.test(href)) return false;
  if (href.startsWith("#")) return true;
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(href);
}

/** External image sources: http(s) only. */
export function isAllowedImageSrc(src: unknown): src is string {
  if (typeof src !== "string" || src.length === 0 || src.length > 4096) return false;
  return /^https?:\/\/[^\s<>"'`\\\u0000-\u001f\u007f]+$/i.test(src);
}

export const MAX_TEXT_LATEX_INLINE = 4000;
export const MAX_LATEX_BLOCK = 20000;
export const MAX_MERMAID = 20000;
export const MAX_RAW = 100000;
