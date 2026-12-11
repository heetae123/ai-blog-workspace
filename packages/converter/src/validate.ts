import {
  ALL_NODE_TYPES,
  BLOCK_TYPES,
  CALLOUT_KINDS,
  INLINE_TYPES,
  LANGUAGE_RE,
  MARK_TYPES,
  MAX_LATEX_BLOCK,
  MAX_MERMAID,
  MAX_RAW,
  MAX_TEXT_LATEX_INLINE,
  TABLE_ALIGNS,
  UUID_RE,
  isAllowedHref,
  isAllowedImageSrc,
} from "./catalog.js";
import { ConverterError } from "./errors.js";
import { canonicalize, utf8Length } from "./hash.js";
import { MAX_DEPTH, MAX_DOCUMENT_BYTES, MAX_NODES } from "./limits.js";
import type { Violation } from "./types.js";

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonPointer(...parts: (string | number)[]): string {
  return parts.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

function tooLarge(what: string, limit: number, actual: number): ConverterError {
  return new ConverterError("A04_INPUT_TOO_LARGE", `${what} exceeds the limit`, {
    what,
    limit,
    actual,
  });
}

/** Iterative depth/node-count check along `content` arrays. Throws A04_INPUT_TOO_LARGE. */
export function checkDocumentLimits(document: unknown): void {
  if (!isObj(document) || !isObj(document.doc)) return;
  const stack: { node: unknown; depth: number }[] = [{ node: document.doc, depth: 1 }];
  let count = 0;
  let maxDepth = 0;
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: unknown; depth: number };
    count++;
    if (depth > maxDepth) maxDepth = depth;
    if (maxDepth > MAX_DEPTH) throw tooLarge("depth", MAX_DEPTH, maxDepth);
    if (count > MAX_NODES) throw tooLarge("nodes", MAX_NODES, count);
    if (isObj(node) && Array.isArray(node.content)) {
      for (const child of node.content) stack.push({ node: child, depth: depth + 1 });
    }
  }
}

/** Throws A04_INPUT_TOO_LARGE when the canonical JSON exceeds 2 MiB. Call only on validated documents. */
export function checkDocumentBytes(canonicalJson: string): void {
  const bytes = utf8Length(canonicalJson);
  if (bytes > MAX_DOCUMENT_BYTES) throw tooLarge("document_bytes", MAX_DOCUMENT_BYTES, bytes);
}

const MAX_VIOLATIONS = 100;

class Collector {
  list: Violation[] = [];
  assetIds = new Set<string>();
  add(path: string, code: string, message: string): void {
    if (this.list.length < MAX_VIOLATIONS) this.list.push({ path, code, message });
  }
}

const ATTR_NAMES: Record<string, readonly string[]> = {
  heading: ["level"],
  orderedList: ["start"],
  taskItem: ["checked"],
  callout: ["kind"],
  codeBlock: ["language"],
  image: ["asset_id", "src", "alt", "title"],
  attachment: ["asset_id", "name"],
  tableHeader: ["align", "colspan", "rowspan", "colwidth"],
  tableCell: ["align", "colspan", "rowspan", "colwidth"],
  mathInline: ["latex"],
  mathBlock: ["latex"],
  mermaid: ["code"],
  unsupportedBlock: ["format", "raw", "reason"],
};

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function checkAttrs(type: string, node: Obj, ptr: string, c: Collector): void {
  const attrsPtr = `${ptr}/attrs`;
  let attrs: Obj = {};
  if (node.attrs !== undefined) {
    if (!isObj(node.attrs)) {
      c.add(attrsPtr, "ATTRS_TYPE", "attrs must be an object");
      return;
    }
    attrs = node.attrs;
  }
  const allowed = ATTR_NAMES[type] ?? [];
  for (const key of Object.keys(attrs)) {
    if (!allowed.includes(key)) c.add(`${attrsPtr}/${key}`, "ATTR_UNKNOWN", `unknown attribute "${key}" on ${type}`);
  }
  const req = (name: string): boolean => {
    if (attrs[name] === undefined) {
      c.add(`${attrsPtr}/${name}`, "ATTR_MISSING", `${type}.${name} is required`);
      return false;
    }
    return true;
  };
  const bad = (name: string, why: string): void =>
    c.add(`${attrsPtr}/${name}`, "ATTR_INVALID", `${type}.${name} ${why}`);

  switch (type) {
    case "heading":
      if (req("level") && !(isInt(attrs.level) && attrs.level >= 1 && attrs.level <= 6)) bad("level", "must be an integer 1-6");
      break;
    case "orderedList":
      if (attrs.start !== undefined && !(isInt(attrs.start) && attrs.start >= 1)) bad("start", "must be an integer >= 1");
      break;
    case "taskItem":
      if (attrs.checked !== undefined && typeof attrs.checked !== "boolean") bad("checked", "must be a boolean");
      break;
    case "callout":
      if (req("kind") && !(CALLOUT_KINDS as readonly unknown[]).includes(attrs.kind)) bad("kind", `must be one of ${CALLOUT_KINDS.join(", ")}`);
      break;
    case "codeBlock": {
      const lang = attrs.language;
      if (lang !== undefined && lang !== null) {
        if (typeof lang !== "string" || !LANGUAGE_RE.test(lang)) bad("language", "must match ^[A-Za-z0-9_+#.-]{1,32}$ or be null");
        else if (lang.toLowerCase() === "mermaid") bad("language", "mermaid must use the mermaid node");
      }
      break;
    }
    case "image": {
      const hasAsset = attrs.asset_id !== undefined && attrs.asset_id !== null;
      const hasSrc = attrs.src !== undefined && attrs.src !== null;
      if (hasAsset === hasSrc) c.add(`${attrsPtr}`, "IMAGE_SOURCE", "image needs exactly one of asset_id and src");
      if (hasAsset) {
        if (typeof attrs.asset_id === "string" && UUID_RE.test(attrs.asset_id)) c.assetIds.add(attrs.asset_id.toLowerCase());
        else bad("asset_id", "must be a UUID");
      }
      if (hasSrc && !isAllowedImageSrc(attrs.src)) bad("src", "must be an http(s) URL");
      if (attrs.alt !== undefined && typeof attrs.alt !== "string") bad("alt", "must be a string");
      if (attrs.title !== undefined && attrs.title !== null && typeof attrs.title !== "string") bad("title", "must be a string or null");
      break;
    }
    case "attachment":
      if (req("asset_id")) {
        if (typeof attrs.asset_id === "string" && UUID_RE.test(attrs.asset_id)) c.assetIds.add(attrs.asset_id.toLowerCase());
        else bad("asset_id", "must be a UUID");
      }
      if (req("name") && !(typeof attrs.name === "string" && attrs.name.length >= 1 && attrs.name.length <= 255)) bad("name", "must be 1-255 characters");
      break;
    case "tableHeader":
    case "tableCell":
      if (attrs.align !== undefined && attrs.align !== null && !(TABLE_ALIGNS as readonly unknown[]).includes(attrs.align)) bad("align", "must be null, left, center or right");
      if (attrs.colspan !== undefined && attrs.colspan !== 1) bad("colspan", "only 1 is allowed");
      if (attrs.rowspan !== undefined && attrs.rowspan !== 1) bad("rowspan", "only 1 is allowed");
      if (attrs.colwidth !== undefined && attrs.colwidth !== null) bad("colwidth", "is not stored");
      break;
    case "mathInline":
      if (req("latex") && !(typeof attrs.latex === "string" && attrs.latex.length >= 1 && attrs.latex.length <= MAX_TEXT_LATEX_INLINE)) bad("latex", `must be 1-${MAX_TEXT_LATEX_INLINE} characters`);
      break;
    case "mathBlock":
      if (req("latex") && !(typeof attrs.latex === "string" && attrs.latex.length >= 1 && attrs.latex.length <= MAX_LATEX_BLOCK)) bad("latex", `must be 1-${MAX_LATEX_BLOCK} characters`);
      break;
    case "mermaid":
      if (req("code") && !(typeof attrs.code === "string" && attrs.code.length >= 1 && attrs.code.length <= MAX_MERMAID)) bad("code", `must be 1-${MAX_MERMAID} characters`);
      break;
    case "unsupportedBlock":
      if (req("format") && attrs.format !== "markdown" && attrs.format !== "html") bad("format", "must be markdown or html");
      if (req("raw") && !(typeof attrs.raw === "string" && attrs.raw.length >= 1 && attrs.raw.length <= MAX_RAW)) bad("raw", `must be 1-${MAX_RAW} characters`);
      if (req("reason") && !(typeof attrs.reason === "string" && /^A04_[A-Z0-9_]+$/.test(attrs.reason))) bad("reason", "must be a warning code");
      break;
    default:
      break;
  }
}

function checkMarks(marks: unknown, ptr: string, c: Collector): void {
  if (marks === undefined) return;
  if (!Array.isArray(marks)) {
    c.add(`${ptr}/marks`, "MARKS_TYPE", "marks must be an array");
    return;
  }
  const seen = new Set<string>();
  marks.forEach((mark, i) => {
    const mp = `${ptr}/marks/${i}`;
    if (!isObj(mark)) {
      c.add(mp, "MARK_TYPE", "mark must be an object");
      return;
    }
    for (const key of Object.keys(mark)) {
      if (key !== "type" && key !== "attrs") c.add(`${mp}/${key}`, "KEY_UNKNOWN", `unknown mark key "${key}"`);
    }
    const t = mark.type;
    if (typeof t !== "string" || !MARK_TYPES.has(t)) {
      c.add(`${mp}/type`, "MARK_UNKNOWN", `unknown mark type`);
      return;
    }
    if (seen.has(t)) c.add(mp, "MARK_DUPLICATE", `mark ${t} appears twice`);
    seen.add(t);
    if (mark.attrs !== undefined && !isObj(mark.attrs)) {
      c.add(`${mp}/attrs`, "ATTRS_TYPE", "attrs must be an object");
      return;
    }
    const attrs = (mark.attrs ?? {}) as Obj;
    if (t === "link") {
      for (const key of Object.keys(attrs)) {
        if (key !== "href" && key !== "title") c.add(`${mp}/attrs/${key}`, "ATTR_UNKNOWN", `unknown attribute "${key}" on link`);
      }
      if (attrs.href === undefined) c.add(`${mp}/attrs/href`, "ATTR_MISSING", "link.href is required");
      else if (!isAllowedHref(attrs.href)) c.add(`${mp}/attrs/href`, "HREF_NOT_ALLOWED", "link.href must be http:, https:, mailto: or #anchor");
      if (attrs.title !== undefined && attrs.title !== null && typeof attrs.title !== "string") c.add(`${mp}/attrs/title`, "ATTR_INVALID", "link.title must be a string or null");
    } else {
      for (const key of Object.keys(attrs)) c.add(`${mp}/attrs/${key}`, "ATTR_UNKNOWN", `mark ${t} takes no attributes`);
    }
  });
  if (seen.has("code") && seen.size > 1) c.add(`${ptr}/marks`, "MARK_CONFLICT", "code cannot be combined with other marks");
}

function validateNode(node: unknown, ptr: string, c: Collector, ctx: { tableCols?: (string | null)[] }): void {
  if (!isObj(node)) {
    c.add(ptr, "NODE_TYPE", "node must be an object");
    return;
  }
  for (const key of Object.keys(node)) {
    if (!["type", "attrs", "content", "text", "marks"].includes(key)) c.add(`${ptr}/${key}`, "KEY_UNKNOWN", `unknown node key "${key}"`);
  }
  const type = node.type;
  if (typeof type !== "string" || !ALL_NODE_TYPES.has(type)) {
    c.add(`${ptr}/type`, "NODE_UNKNOWN", "unknown node type");
    return;
  }
  if (type === "text") {
    if (typeof node.text !== "string" || node.text.length < 1) c.add(`${ptr}/text`, "TEXT_EMPTY", "text must be a non-empty string");
    if (node.content !== undefined) c.add(`${ptr}/content`, "CHILD_NOT_ALLOWED", "text has no children");
    if (node.attrs !== undefined) c.add(`${ptr}/attrs`, "ATTR_UNKNOWN", "text has no attributes");
    checkMarks(node.marks, ptr, c);
    return;
  }
  if (node.text !== undefined) c.add(`${ptr}/text`, "KEY_UNKNOWN", `${type} cannot have text`);
  if (node.marks !== undefined) c.add(`${ptr}/marks`, "KEY_UNKNOWN", `${type} cannot have marks`);
  checkAttrs(type, node, ptr, c);

  let kids: unknown[] = [];
  if (node.content !== undefined) {
    if (!Array.isArray(node.content)) {
      c.add(`${ptr}/content`, "CONTENT_TYPE", "content must be an array");
      return;
    }
    kids = node.content;
  }
  const kidType = (k: unknown): string => (isObj(k) && typeof k.type === "string" ? k.type : "");
  const needOne = (): void => {
    if (kids.length < 1) c.add(`${ptr}/content`, "CHILD_COUNT", `${type} needs at least one child`);
  };
  const eachIn = (allowed: ReadonlySet<string>, label: string): void => {
    kids.forEach((k, i) => {
      if (!allowed.has(kidType(k))) c.add(`${ptr}/content/${i}`, "CHILD_NOT_ALLOWED", `${kidType(k) || "node"} is not allowed in ${type} (${label})`);
    });
  };
  switch (type) {
    case "doc":
    case "blockquote":
    case "callout":
      needOne();
      eachIn(BLOCK_TYPES, "blocks");
      break;
    case "paragraph":
    case "heading":
      eachIn(INLINE_TYPES, "inline");
      break;
    case "bulletList":
    case "orderedList":
      needOne();
      eachIn(new Set(["listItem"]), "listItem");
      break;
    case "taskList":
      needOne();
      eachIn(new Set(["taskItem"]), "taskItem");
      break;
    case "listItem":
    case "taskItem":
      needOne();
      kids.forEach((k, i) => {
        const t = kidType(k);
        if (i === 0 ? t !== "paragraph" : !BLOCK_TYPES.has(t)) c.add(`${ptr}/content/${i}`, "CHILD_NOT_ALLOWED", i === 0 ? `${type} must start with a paragraph` : `${t || "node"} is not allowed in ${type}`);
      });
      break;
    case "codeBlock":
      kids.forEach((k, i) => {
        if (kidType(k) !== "text") c.add(`${ptr}/content/${i}`, "CHILD_NOT_ALLOWED", "codeBlock holds text only");
        else if (isObj(k) && Array.isArray(k.marks) && k.marks.length > 0) c.add(`${ptr}/content/${i}/marks`, "MARK_NOT_ALLOWED", "codeBlock text has no marks");
      });
      break;
    case "table": {
      needOne();
      eachIn(new Set(["tableRow"]), "tableRow");
      let cols = -1;
      const aligns: (string | null)[] = [];
      kids.forEach((row, ri) => {
        if (!isObj(row) || !Array.isArray(row.content)) return;
        const cells = row.content;
        if (cols < 0) cols = cells.length;
        else if (cells.length !== cols) c.add(`${ptr}/content/${ri}`, "TABLE_SHAPE", "every row needs the same number of cells");
        cells.forEach((cell, ci) => {
          const want = ri === 0 ? "tableHeader" : "tableCell";
          if (kidType(cell) !== want && ALL_NODE_TYPES.has(kidType(cell))) c.add(`${ptr}/content/${ri}/content/${ci}`, "TABLE_CELL_TYPE", ri === 0 ? "the first row holds tableHeader only" : "body rows hold tableCell only");
          const raw = isObj(cell) && isObj(cell.attrs) ? cell.attrs.align : null;
          const align = typeof raw === "string" ? raw : null;
          if (ci >= aligns.length) aligns.push(align);
          else if (aligns[ci] !== align) c.add(`${ptr}/content/${ri}/content/${ci}/attrs/align`, "TABLE_ALIGN", "cells of one column share the same align");
        });
      });
      break;
    }
    case "tableRow":
      needOne();
      eachIn(new Set(["tableHeader", "tableCell"]), "cells");
      break;
    case "tableHeader":
    case "tableCell":
      needOne();
      eachIn(new Set(["paragraph"]), "paragraph");
      break;
    default:
      if (kids.length > 0) c.add(`${ptr}/content`, "CHILD_NOT_ALLOWED", `${type} has no children`);
  }
  kids.forEach((k, i) => validateNode(k, `${ptr}/content/${i}`, c, ctx));
}

/**
 * Validates a Document against the node/mark catalog (9.1). Returns violations (empty = valid).
 * Throws ConverterError A04_INPUT_TOO_LARGE when depth, node count or canonical size exceed the limits (9.5).
 */
export function validateDocument(document: unknown): Violation[] {
  checkDocumentLimits(document);
  const c = new Collector();
  if (!isObj(document)) {
    return [{ path: "", code: "DOCUMENT_TYPE", message: "document must be an object" }];
  }
  for (const key of Object.keys(document)) {
    if (!["schema_version", "doc", "asset_ids"].includes(key)) c.add(`/${key}`, "KEY_UNKNOWN", `unknown document key "${key}"`);
  }
  if (document.schema_version !== 1) c.add("/schema_version", "SCHEMA_VERSION", "schema_version must be 1");
  if (!isObj(document.doc) || document.doc.type !== "doc") c.add("/doc", "DOC_ROOT", "doc must be a node of type doc");
  else validateNode(document.doc, "/doc", c, {});

  const ids = document.asset_ids;
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string" && UUID_RE.test(x))) {
    c.add("/asset_ids", "ASSET_IDS_TYPE", "asset_ids must be an array of UUIDs");
  } else {
    const expected = [...c.assetIds].sort();
    const given = ids.map((x) => x.toLowerCase());
    const sortedUnique = given.length === new Set(given).size && given.every((x, i) => i === 0 || (given[i - 1] as string) < x);
    if (!sortedUnique || given.length !== expected.length || given.some((x, i) => x !== expected[i])) {
      c.add("/asset_ids", "ASSET_IDS_MISMATCH", "asset_ids must be the sorted unique set of asset_id values used in doc");
    }
  }
  if (c.list.length === 0) checkDocumentBytes(canonicalize(document));
  return c.list;
}
