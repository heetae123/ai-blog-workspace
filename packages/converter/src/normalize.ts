/**
 * normalize(): the canonical form used by JSON -> JSON, by the Markdown serializer and by the
 * round-trip guarantee (MODULE_CONTRACTS.md 9.2). Input must already satisfy the catalog.
 */
import MarkdownIt from "markdown-it";
import { MARK_ORDER } from "./catalog.js";
import { SCHEMA_VERSION } from "./version.js";
import type { Document, Mark, MarkType, Node } from "./types.js";

const urlNormalizer = new MarkdownIt();

/** Percent-encoding identical to what the Markdown parser produces for destinations. */
export function normalizeUrl(url: string): string {
  return urlNormalizer.normalizeLink(url);
}

export interface NormalizeOptions {
  /** Receives the JSON Pointer (in the input document) of every whitespace/empty-paragraph change. */
  onWhitespaceChange?: (path: string) => void;
}

function sameMarks(a: Mark[] | undefined, b: Mark[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function normMarks(marks: Mark[] | undefined): Mark[] | undefined {
  if (!marks || marks.length === 0) return undefined;
  const byType = new Map<MarkType, Mark>();
  for (const m of marks) {
    if (m.type === "link") {
      const attrs = (m.attrs ?? {}) as Record<string, unknown>;
      byType.set("link", {
        type: "link",
        attrs: {
          href: normalizeUrl(String(attrs.href)),
          title: typeof attrs.title === "string" ? attrs.title : null,
        },
      });
    } else byType.set(m.type, { type: m.type });
  }
  if (byType.has("code")) return [{ type: "code" }];
  const out = MARK_ORDER.filter((t) => byType.has(t)).map((t) => byType.get(t) as Mark);
  return out.length > 0 ? out : undefined;
}

function textNode(text: string, marks: Mark[] | undefined): Node {
  const n: Node = { type: "text", text };
  if (marks && marks.length > 0) n.marks = marks;
  return n;
}

function hasCode(n: Node): boolean {
  return (n.marks ?? []).some((m) => m.type === "code");
}

function normInline(kids: Node[] | undefined, ptr: string, opts: NormalizeOptions): Node[] {
  let changed = false;
  let items: Node[] = [];
  (kids ?? []).forEach((k) => {
    if (k.type === "text") {
      let text = k.text ?? "";
      if (/[\r\n]/.test(text)) {
        text = text.replace(/\r\n|\r|\n/g, " ");
        changed = true;
      }
      if (text.length > 0) items.push(textNode(text, normMarks(k.marks)));
    } else if (k.type === "hardBreak") {
      items.push({ type: "hardBreak" });
    } else if (k.type === "mathInline") {
      const raw = String((k.attrs ?? {}).latex);
      const latex = raw.replace(/\s*[\r\n]+\s*/g, " ").trim();
      if (latex !== raw) changed = true;
      if (latex.length > 0) items.push({ type: "mathInline", attrs: { latex } });
    }
  });

  // Whitespace at the inner edge of a bold/italic/strike run cannot be expressed: move it outside.
  for (const type of ["bold", "italic", "strike"] as const) {
    const carries = (n: Node | undefined): boolean =>
      n !== undefined && n.type === "text" && !hasCode(n) && (n.marks ?? []).some((m) => m.type === type);
    const next: Node[] = [];
    let k = 0;
    while (k < items.length) {
      if (!carries(items[k])) {
        next.push(items[k] as Node);
        k++;
        continue;
      }
      let end = k;
      while (carries(items[end])) end++;
      const run = items.slice(k, end);
      const without = (n: Node, text: string): Node =>
        textNode(text, normMarks((n.marks ?? []).filter((m) => m.type !== type)));
      const before: Node[] = [];
      const after: Node[] = [];
      while (run.length > 0) {
        const n = run[0] as Node;
        const text = n.text as string;
        const lead = /^\s*/.exec(text)?.[0] ?? "";
        if (lead.length === 0) break;
        changed = true;
        before.push(without(n, lead));
        if (lead.length === text.length) run.shift();
        else {
          run[0] = textNode(text.slice(lead.length), n.marks);
          break;
        }
      }
      while (run.length > 0) {
        const n = run[run.length - 1] as Node;
        const text = n.text as string;
        const trail = /\s*$/.exec(text)?.[0] ?? "";
        if (trail.length === 0) break;
        changed = true;
        after.unshift(without(n, trail));
        if (trail.length === text.length) run.pop();
        else {
          run[run.length - 1] = textNode(text.slice(0, text.length - trail.length), n.marks);
          break;
        }
      }
      next.push(...before, ...run, ...after);
      k = end;
    }
    items = next;
  }

  const merge = (list: Node[]): Node[] => {
    const out: Node[] = [];
    for (const n of list) {
      const prev = out[out.length - 1];
      if (prev && prev.type === "text" && n.type === "text" && sameMarks(prev.marks, n.marks)) {
        out[out.length - 1] = textNode((prev.text as string) + (n.text as string), prev.marks);
      } else out.push(n);
    }
    return out;
  };
  items = merge(items);

  // Trim container edges and the neighbourhood of hard breaks (a trailing "\" is not a break).
  const trimmed: Node[] = [];
  items.forEach((n, i) => {
    if (n.type !== "text" || hasCode(n)) {
      trimmed.push(n);
      return;
    }
    let text = n.text as string;
    const prev = items[i - 1];
    const next = items[i + 1];
    if (!prev || prev.type === "hardBreak") text = text.replace(/^\s+/, "");
    if (!next || next.type === "hardBreak") text = text.replace(/\s+$/, "");
    if (text !== n.text) changed = true;
    if (text.length > 0) trimmed.push(textNode(text, n.marks));
  });
  items = merge(trimmed);
  while (items.length > 0 && (items[0] as Node).type === "hardBreak") {
    items.shift();
    changed = true;
  }
  while (items.length > 0 && (items[items.length - 1] as Node).type === "hardBreak") {
    items.pop();
    changed = true;
  }
  if (changed) opts.onWhitespaceChange?.(ptr);
  return items;
}

function emptyParagraph(): Node {
  return { type: "paragraph" };
}

function isEmptyParagraph(n: Node): boolean {
  return n.type === "paragraph" && (!n.content || n.content.length === 0);
}

function withContent(node: Node, content: Node[]): Node {
  if (content.length > 0) node.content = content;
  return node;
}

function normBlocks(
  kids: Node[] | undefined,
  ptr: string,
  opts: NormalizeOptions,
  mode: "container" | "item" | "cell",
): Node[] {
  const src = kids ?? [];
  const out: Node[] = [];
  src.forEach((k, i) => {
    const n = normNode(k, `${ptr}/${i}`, opts);
    if (isEmptyParagraph(n) && src.length > 1) {
      const keepFirst = (mode === "item" && i === 0) || mode === "cell";
      if (!keepFirst) {
        opts.onWhitespaceChange?.(`${ptr}/${i}`);
        return;
      }
    }
    out.push(n);
  });
  if (mode === "item" && out.length > 1 && isEmptyParagraph(out[0] as Node) && (out[1] as Node).type === "paragraph") {
    out.shift();
    opts.onWhitespaceChange?.(`${ptr}/0`);
  }
  if (mode === "cell" && out.length > 1) {
    const nonEmpty = out.filter((n) => !isEmptyParagraph(n));
    if (nonEmpty.length > 0 && nonEmpty.length < out.length) {
      opts.onWhitespaceChange?.(ptr);
      return nonEmpty;
    }
  }
  if (out.length === 0) out.push(emptyParagraph());
  return out;
}

function collectText(n: Node): string {
  return (n.content ?? []).map((c) => c.text ?? "").join("");
}

function normNode(node: Node, ptr: string, opts: NormalizeOptions): Node {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>;
  const cp = `${ptr}/content`;
  switch (node.type) {
    case "paragraph":
      return withContent({ type: "paragraph" }, normInline(node.content, ptr, opts));
    case "heading":
      return withContent({ type: "heading", attrs: { level: attrs.level } }, normInline(node.content, ptr, opts));
    case "bulletList":
    case "taskList":
      return {
        type: node.type,
        content: (node.content ?? []).map((c, i) => normNode(c, `${cp}/${i}`, opts)),
      };
    case "orderedList":
      return {
        type: "orderedList",
        attrs: { start: typeof attrs.start === "number" ? attrs.start : 1 },
        content: (node.content ?? []).map((c, i) => normNode(c, `${cp}/${i}`, opts)),
      };
    case "listItem":
      return { type: "listItem", content: normBlocks(node.content, cp, opts, "item") };
    case "taskItem":
      return {
        type: "taskItem",
        attrs: { checked: attrs.checked === true },
        content: normBlocks(node.content, cp, opts, "item"),
      };
    case "blockquote":
      return { type: "blockquote", content: normBlocks(node.content, cp, opts, "container") };
    case "callout":
      return {
        type: "callout",
        attrs: { kind: attrs.kind },
        content: normBlocks(node.content, cp, opts, "container"),
      };
    case "codeBlock": {
      const text = collectText(node);
      const n: Node = {
        type: "codeBlock",
        attrs: { language: typeof attrs.language === "string" ? attrs.language : null },
      };
      if (text.length > 0) n.content = [{ type: "text", text }];
      return n;
    }
    case "horizontalRule":
      return { type: "horizontalRule" };
    case "hardBreak":
      return { type: "hardBreak" };
    case "image": {
      const assetId = typeof attrs.asset_id === "string" ? attrs.asset_id.toLowerCase() : null;
      return {
        type: "image",
        attrs: {
          asset_id: assetId,
          src: assetId === null && typeof attrs.src === "string" ? normalizeUrl(attrs.src) : null,
          alt: typeof attrs.alt === "string" ? attrs.alt : "",
          title: typeof attrs.title === "string" ? attrs.title : null,
        },
      };
    }
    case "attachment":
      return {
        type: "attachment",
        attrs: { asset_id: String(attrs.asset_id).toLowerCase(), name: attrs.name },
      };
    case "table":
      return {
        type: "table",
        content: (node.content ?? []).map((c, i) => normNode(c, `${cp}/${i}`, opts)),
      };
    case "tableRow":
      return {
        type: "tableRow",
        content: (node.content ?? []).map((c, i) => normNode(c, `${cp}/${i}`, opts)),
      };
    case "tableHeader":
    case "tableCell":
      return {
        type: node.type,
        attrs: { align: typeof attrs.align === "string" ? attrs.align : null },
        content: normBlocks(node.content, cp, opts, "cell"),
      };
    case "mathInline":
    case "mathBlock":
      return { type: node.type, attrs: { latex: attrs.latex } };
    case "mermaid":
      return { type: "mermaid", attrs: { code: attrs.code } };
    case "unsupportedBlock":
      return {
        type: "unsupportedBlock",
        attrs: { format: attrs.format, raw: attrs.raw, reason: attrs.reason },
      };
    default:
      return JSON.parse(JSON.stringify(node)) as Node;
  }
}

/** Sorted unique lower-case asset ids referenced by image and attachment nodes. */
export function collectAssetIds(root: Node): string[] {
  const ids = new Set<string>();
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    const id = n.attrs?.asset_id;
    if ((n.type === "image" || n.type === "attachment") && typeof id === "string") ids.add(id.toLowerCase());
    for (const c of n.content ?? []) stack.push(c);
  }
  return [...ids].sort();
}

/** Builds the canonical doc from a (possibly un-normalized) root node. */
export function normalizeDocument(document: Document, opts: NormalizeOptions = {}): Document {
  const root = document.doc;
  const content = normBlocks(root.content, "/doc/content", opts, "container");
  const doc: Node = { type: "doc", content };
  return { schema_version: SCHEMA_VERSION, doc, asset_ids: collectAssetIds(doc) };
}
