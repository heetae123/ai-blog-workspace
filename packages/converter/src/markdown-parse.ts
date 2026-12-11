/** Markdown (GFM + math + mermaid + alerts + asset://) -> Tiptap JSON Document (MODULE_CONTRACTS.md 9.2, 9.3). */
import MarkdownIt from "markdown-it";
import type { Env, MarkdownIt as Md, StateBlock, StateInline, Token } from "markdown-it";
import { LANGUAGE_RE, UUID_RE, isAllowedHref, isAllowedImageSrc } from "./catalog.js";
import { ConverterError } from "./errors.js";
import { warningMessage } from "./messages.js";
import { normalizeDocument } from "./normalize.js";
import type { Document, Mark, Node, Warning } from "./types.js";
import { validateDocument } from "./validate.js";

// ---------------------------------------------------------------- markdown-it configuration

function mathBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const sc = state.sCount;
  const bm = state.bMarks;
  const ts = state.tShift;
  const em = state.eMarks;
  if ((sc[startLine] as number) - state.blkIndent >= 4) return false;
  let pos = (bm[startLine] as number) + (ts[startLine] as number);
  let max = em[startLine] as number;
  if (state.src.slice(pos, max).trim() !== "$$") return false;
  let next = startLine + 1;
  let found = false;
  for (; next < endLine; next++) {
    pos = (bm[next] as number) + (ts[next] as number);
    max = em[next] as number;
    if (pos < max && (sc[next] as number) < state.blkIndent) break;
    if ((sc[next] as number) - state.blkIndent < 4 && state.src.slice(pos, max).trim() === "$$") {
      found = true;
      break;
    }
  }
  if (!found) return false;
  const content = state.getLines(startLine + 1, next, sc[startLine] as number, true).replace(/\n$/, "");
  if (content.trim().length === 0) return false;
  if (silent) return true;
  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.content = content;
  token.markup = "$$";
  token.map = [startLine, next + 1];
  state.line = next + 1;
  return true;
}

function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x24) return false;
  const first = src.charAt(start + 1);
  if (first === "" || first === "$" || /\s/.test(first)) return false;
  let j = start + 1;
  while (j < src.length) {
    const ch = src.charCodeAt(j);
    if (ch === 0x5c) {
      j += 2;
      continue;
    }
    if (ch === 0x0a) return false;
    if (ch === 0x24) break;
    j++;
  }
  if (j >= src.length) return false;
  if (/\s/.test(src.charAt(j - 1))) return false;
  if (/[0-9]/.test(src.charAt(j + 1))) return false;
  if (!silent) {
    const token = state.push("math_inline", "math", 0);
    token.content = src.slice(start + 1, j);
    token.markup = "$";
  }
  state.pos = j + 1;
  return true;
}

/** `[^1]: text` lines are kept as plain paragraphs (footnotes are unsupported) instead of becoming link definitions. */
function footnoteDefinitionRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (silent) return false;
  if ((state.sCount[startLine] as number) - state.blkIndent >= 4) return false;
  const pos = (state.bMarks[startLine] as number) + (state.tShift[startLine] as number);
  const max = state.eMarks[startLine] as number;
  if (!/^\[\^[^\]\s]+\]:/.test(state.src.slice(pos, max))) return false;
  let next = startLine + 1;
  while (next < endLine && !state.isEmpty(next) && (state.sCount[next] as number) >= state.blkIndent) next++;
  const oldParent = state.parentType;
  state.parentType = "paragraph";
  const content = state.getLines(startLine, next, state.blkIndent, false).trim();
  state.line = next;
  let t = state.push("paragraph_open", "p", 1);
  t.map = [startLine, next];
  t = state.push("inline", "", 0);
  t.content = content;
  t.map = [startLine, next];
  t.children = [];
  state.push("paragraph_close", "p", -1);
  state.parentType = oldParent;
  return true;
}

function createParser(): Md {
  const md = new MarkdownIt("default", { html: true, linkify: true, typographer: false, breaks: false });
  // Links are validated by the converter (allow list, warnings) rather than silently dropped by markdown-it.
  md.validateLink = () => true;
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
  md.linkify.add("ftp:", null);
  md.linkify.add("//", null);
  md.inline.ruler.before("escape", "math_inline", mathInlineRule);
  md.block.ruler.before("fence", "math_block", mathBlockRule, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.block.ruler.before("reference", "footnote_definition", footnoteDefinitionRule);
  return md;
}

const md = createParser();

// ---------------------------------------------------------------- conversion

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i;
const TASK_RE = /^\[( |x|X)\](?:\s+|$)/;
function attr(tok: Token, name: string): string | null {
  const v = tok.attrGet(name);
  return v === null || v === undefined ? null : String(v);
}

const ASSET_RE = /^asset:\/\/([0-9a-fA-F-]{36})$/;
const FRONT_MATTER_RE = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/;

type Run = "paragraph" | "heading" | "cell";

class Converter {
  warnings: Warning[] = [];
  syntaxNormalized = false;
  private i = 0;

  private tokens: Token[];
  private lineOffset: number;

  constructor(tokens: Token[], lineOffset: number) {
    this.tokens = tokens;
    this.lineOffset = lineOffset;
  }

  private line(tok: Token | undefined): number {
    return (tok?.map?.[0] ?? 0) + 1 + this.lineOffset;
  }

  private warn(severity: Warning["severity"], code: string, line: number | null): void {
    this.warnings.push({ severity, code, path: line === null ? "" : `L${line}`, message: warningMessage(code) });
  }

  blocks(endType: string | null = null): Node[] {
    const out: Node[] = [];
    while (this.i < this.tokens.length) {
      const t = this.tokens[this.i] as Token;
      if (endType !== null && t.type === endType) return out;
      switch (t.type) {
        case "paragraph_open": {
          const inline = this.tokens[this.i + 1] as Token;
          this.i += 3;
          out.push(...this.paragraph(inline));
          break;
        }
        case "heading_open": {
          const inline = this.tokens[this.i + 1] as Token;
          if (!t.markup.startsWith("#")) this.syntaxNormalized = true;
          this.i += 3;
          const nodes = this.inline(inline.children ?? [], this.line(inline), "heading").inline;
          const heading: Node = { type: "heading", attrs: { level: Number(t.tag.slice(1)) } };
          if (nodes.length > 0) heading.content = nodes;
          out.push(heading);
          break;
        }
        case "bullet_list_open":
        case "ordered_list_open":
          out.push(...this.list(t));
          break;
        case "blockquote_open":
          out.push(this.blockquote());
          break;
        case "fence":
          this.i++;
          out.push(this.fence(t));
          break;
        case "code_block":
          this.i++;
          this.syntaxNormalized = true;
          out.push(this.codeBlock(null, t.content));
          break;
        case "hr":
          this.i++;
          if (t.markup !== "---") this.syntaxNormalized = true;
          out.push({ type: "horizontalRule" });
          break;
        case "html_block": {
          this.i++;
          const raw = t.content.replace(/\n+$/, "");
          if (raw.length > 0) {
            this.warn("WARNING", "A04_RAW_HTML_PRESERVED", this.line(t));
            out.push({
              type: "unsupportedBlock",
              attrs: { format: "html", raw, reason: "A04_RAW_HTML_PRESERVED" },
            });
          }
          break;
        }
        case "table_open":
          out.push(this.table());
          break;
        case "math_block":
          this.i++;
          out.push({ type: "mathBlock", attrs: { latex: t.content } });
          break;
        default:
          this.i++;
      }
    }
    return out;
  }

  private codeBlock(language: string | null, content: string): Node {
    const code = content.replace(/\n$/, "");
    const node: Node = { type: "codeBlock", attrs: { language } };
    if (code.length > 0) node.content = [{ type: "text", text: code }];
    return node;
  }

  private fence(t: Token): Node {
    const info = t.info.trim();
    const lang = info.split(/\s+/)[0] ?? "";
    const code = t.content.replace(/\n$/, "");
    if (lang.toLowerCase() === "mermaid") {
      if (code.length > 0) return { type: "mermaid", attrs: { code } };
      this.syntaxNormalized = true;
      return this.codeBlock(null, "");
    }
    let language: string | null = null;
    if (lang.length > 0) {
      if (LANGUAGE_RE.test(lang)) language = lang;
      else this.syntaxNormalized = true;
    }
    if (info !== lang) this.syntaxNormalized = true;
    return this.codeBlock(language, t.content);
  }

  private blockquote(): Node {
    const p = this.tokens[this.i + 1];
    const inl = this.tokens[this.i + 2];
    let kind: string | null = null;
    if (p?.type === "paragraph_open" && inl?.type === "inline" && inl.children && inl.children.length > 0) {
      const first = inl.children[0] as Token;
      const second = inl.children[1];
      const m = first.type === "text" ? ALERT_RE.exec(first.content) : null;
      if (m && (second === undefined || second.type === "softbreak")) {
        kind = (m[1] as string).toUpperCase();
        inl.children.splice(0, second === undefined ? 1 : 2);
      }
    }
    this.i++;
    const content = this.blocks("blockquote_close");
    this.i++;
    return kind === null
      ? { type: "blockquote", content }
      : { type: "callout", attrs: { kind }, content };
  }

  private list(open: Token): Node[] {
    const ordered = open.type === "ordered_list_open";
    if (!ordered && open.markup !== "-") this.syntaxNormalized = true;
    let start = 1;
    if (ordered) {
      const raw = Number.parseInt(attr(open, "start") ?? "1", 10);
      start = Number.isFinite(raw) && raw >= 1 ? raw : 1;
      if (raw === 0) this.syntaxNormalized = true;
    }
    const closeType = ordered ? "ordered_list_close" : "bullet_list_close";
    this.i++;
    const items: { task: boolean; node: Node }[] = [];
    while (this.i < this.tokens.length && (this.tokens[this.i] as Token).type !== closeType) {
      const t = this.tokens[this.i] as Token;
      if (t.type !== "list_item_open") {
        this.i++;
        continue;
      }
      this.i++;
      const blocks = this.blocks("list_item_close");
      this.i++;
      let task = false;
      let checked = false;
      const first = blocks[0];
      if (!ordered && first?.type === "paragraph" && first.content?.[0]?.type === "text") {
        const head = first.content[0];
        const m = TASK_RE.exec(head.text as string);
        if (m && !head.marks) {
          task = true;
          checked = (m[1] as string).toLowerCase() === "x";
          const rest = (head.text as string).slice(m[0].length);
          if (rest.length > 0) head.text = rest;
          else first.content.shift();
          if (first.content.length > 0 && (first.content[0] as Node).type === "hardBreak") first.content.shift();
        }
      }
      if (blocks.length === 0 || (blocks[0] as Node).type !== "paragraph") {
        blocks.unshift({ type: "paragraph" });
        this.syntaxNormalized = true;
      }
      if (blocks.length > 0 && blocks[0]?.content?.length === 0) delete blocks[0].content;
      items.push({
        task,
        node: task
          ? { type: "taskItem", attrs: { checked }, content: blocks }
          : { type: "listItem", content: blocks },
      });
    }
    this.i++;
    if (items.length === 0) return [];
    const lists: Node[] = [];
    let run: Node[] = [];
    let runTask = (items[0] as { task: boolean }).task;
    const flush = (): void => {
      if (run.length === 0) return;
      lists.push(
        runTask
          ? { type: "taskList", content: run }
          : ordered
            ? { type: "orderedList", attrs: { start }, content: run }
            : { type: "bulletList", content: run },
      );
      run = [];
    };
    for (const item of items) {
      if (item.task !== runTask) {
        flush();
        runTask = item.task;
        this.syntaxNormalized = true;
      }
      run.push(item.node);
    }
    flush();
    return lists;
  }

  private table(): Node {
    this.i++; // table_open
    const rows: Node[] = [];
    let aligns: (string | null)[] = [];
    let header = true;
    while (this.i < this.tokens.length && (this.tokens[this.i] as Token).type !== "table_close") {
      const t = this.tokens[this.i] as Token;
      if (t.type === "tbody_open") header = false;
      if (t.type === "tr_open") {
        this.i++;
        const cells: Node[] = [];
        while ((this.tokens[this.i] as Token).type !== "tr_close") {
          const c = this.tokens[this.i] as Token;
          if (c.type === "th_open" || c.type === "td_open") {
            const style = attr(c, "style") ?? "";
            const m = /text-align:\s*(left|center|right)/.exec(style);
            const inline = this.tokens[this.i + 1] as Token;
            const nodes = this.inline(inline.children ?? [], this.line(inline), "cell").inline;
            const para: Node = { type: "paragraph" };
            if (nodes.length > 0) para.content = nodes;
            const col = cells.length;
            if (header) aligns[col] = m ? (m[1] as string) : null;
            cells.push({
              type: header ? "tableHeader" : "tableCell",
              attrs: { align: aligns[col] ?? null },
              content: [para],
            });
            this.i += 3;
          } else this.i++;
        }
        this.i++; // tr_close
        rows.push({ type: "tableRow", content: cells });
        continue;
      }
      this.i++;
    }
    this.i++; // table_close
    const width = (rows[0]?.content ?? []).length;
    aligns = aligns.slice(0, width);
    rows.forEach((row, ri) => {
      const cells = row.content as Node[];
      if (cells.length !== width) this.syntaxNormalized = true;
      cells.length = Math.min(cells.length, width);
      while (cells.length < width) {
        cells.push({
          type: ri === 0 ? "tableHeader" : "tableCell",
          attrs: { align: aligns[cells.length] ?? null },
          content: [{ type: "paragraph" }],
        });
      }
    });
    return { type: "table", content: rows };
  }

  /** A paragraph token becomes one or more blocks (an attachment, or paragraphs split around images). */
  private paragraph(inline: Token): Node[] {
    const children = inline.children ?? [];
    const line = this.line(inline);
    const first = children[0];
    const last = children[children.length - 1];
    if (first?.type === "link_open" && last?.type === "link_close" && children.length >= 3) {
      const m = ASSET_RE.exec(attr(first, "href") ?? "");
      const inner = children.slice(1, -1);
      if (m && attr(first, "title") === "attachment" && UUID_RE.test(m[1] as string) && inner.every((c) => c.type === "text" || c.type === "code_inline")) {
        const name = inner.map((c) => c.content).join("");
        if (name.length >= 1 && name.length <= 255) {
          return [{ type: "attachment", attrs: { asset_id: (m[1] as string).toLowerCase(), name } }];
        }
      }
    }
    return this.inline(children, line, "paragraph").blocks;
  }

  private inline(children: Token[], line: number, run: Run): { inline: Node[]; blocks: Node[] } {
    const stack: (Mark | null)[] = [];
    let buffer: Node[] = [];
    const blocks: Node[] = [];
    let htmlWarned = false;
    let footnoteWarned = false;
    let sawImageBlock = false;

    const marksNow = (): Mark[] => stack.filter((m): m is Mark => m !== null);
    const pushText = (text: string, marks: Mark[]): void => {
      if (text.length === 0) return;
      const n: Node = { type: "text", text };
      if (marks.length > 0) n.marks = marks;
      buffer.push(n);
    };
    const flush = (): void => {
      if (buffer.length === 0) return;
      const onlyBlank = buffer.every((n) => n.type === "text" && (n.text as string).trim() === "");
      if (!onlyBlank) blocks.push({ type: "paragraph", content: buffer });
      buffer = [];
    };

    for (const tok of children) {
      switch (tok.type) {
        case "text":
        case "text_special": {
          if (!footnoteWarned && /\[\^[^\]\s]+\]/.test(tok.content)) {
            footnoteWarned = true;
            this.warn("WARNING", "A04_FOOTNOTE_UNSUPPORTED", line);
          }
          pushText(tok.content, marksNow());
          break;
        }
        case "code_inline": {
          const others = marksNow();
          if (others.some((m) => m.type === "link")) {
            this.warn("WARNING", "A04_LINK_REMOVED", line);
          } else if (others.length > 0) this.syntaxNormalized = true;
          pushText(tok.content, [{ type: "code" }]);
          break;
        }
        case "softbreak":
          pushText(" ", marksNow());
          break;
        case "hardbreak":
          buffer.push({ type: "hardBreak" });
          break;
        case "em_open":
          if (tok.markup === "_") this.syntaxNormalized = true;
          stack.push({ type: "italic" });
          break;
        case "strong_open":
          if (tok.markup === "__") this.syntaxNormalized = true;
          stack.push({ type: "bold" });
          break;
        case "s_open":
          stack.push({ type: "strike" });
          break;
        case "em_close":
        case "strong_close":
        case "s_close":
        case "link_close":
          stack.pop();
          break;
        case "link_open": {
          const href = attr(tok, "href") ?? "";
          if (tok.markup === "linkify" || tok.markup === "autolink") this.syntaxNormalized = true;
          if (isAllowedHref(href)) {
            stack.push({ type: "link", attrs: { href, title: attr(tok, "title") ?? null } });
          } else {
            stack.push(null);
            if (tok.markup !== "linkify") {
              this.warn("WARNING", "A04_LINK_REMOVED", line);
            }
          }
          break;
        }
        case "image": {
          const src = attr(tok, "src") ?? "";
          const title = attr(tok, "title");
          const alt = (tok.children ?? [])
            .map((c) => (c.type === "text" || c.type === "code_inline" || c.type === "text_special" ? c.content : c.type === "softbreak" || c.type === "hardbreak" ? " " : ""))
            .join("");
          const asset = ASSET_RE.exec(src);
          let image: Node | null = null;
          if (run === "paragraph") {
            if (asset && UUID_RE.test(asset[1] as string)) {
              image = { type: "image", attrs: { asset_id: (asset[1] as string).toLowerCase(), src: null, alt, title: title ?? null } };
            } else if (isAllowedImageSrc(src)) {
              this.warn("WARNING", "A04_EXTERNAL_IMAGE_LINKED", line);
              image = { type: "image", attrs: { asset_id: null, src, alt, title: title ?? null } };
            }
          }
          if (image !== null) {
            if (marksNow().some((m) => m.type === "link")) {
              this.warn("WARNING", "A04_LINK_REMOVED", line);
            }
            flush();
            blocks.push(image);
            sawImageBlock = true;
          } else {
            this.warn("WARNING", "A04_IMAGE_SRC_REMOVED", line);
            pushText(alt, marksNow());
          }
          break;
        }
        case "html_inline":
          if (run === "cell" && /^<br\s*\/?>$/i.test(tok.content)) {
            buffer.push({ type: "hardBreak" });
          } else {
            if (!htmlWarned) {
              htmlWarned = true;
              this.warn("WARNING", "A04_INLINE_HTML_AS_TEXT", line);
            }
            pushText(tok.content, marksNow());
          }
          break;
        case "math_inline":
          buffer.push({ type: "mathInline", attrs: { latex: tok.content } });
          break;
        default:
          break;
      }
    }

    if (run !== "paragraph") return { inline: buffer, blocks: [] };
    flush();
    if (sawImageBlock && blocks.length > 1) {
      this.warn("INFO", "A04_IMAGE_BLOCKIFIED", line);
    }
    if (blocks.length === 0) blocks.push({ type: "paragraph" });
    return { inline: [], blocks };
  }
}

export interface ParseResult {
  document: Document;
  warnings: Warning[];
}

export function parseMarkdown(markdown: string): ParseResult {
  let text = markdown.replace(/\r\n?/g, "\n");
  if (text.startsWith("\uFEFF")) text = text.slice(1);

  const lead: Node[] = [];
  const warnings: Warning[] = [];
  let lineOffset = 0;
  const fm = FRONT_MATTER_RE.exec(text);
  if (fm && fm[1] !== undefined && /^(?:[A-Za-z0-9_"'-][^\n]*:(?:\s|$)|#[^\n#])/.test(fm[1])) {
    const raw = fm[0].replace(/\n$/, "");
    lead.push({
      type: "unsupportedBlock",
      attrs: { format: "markdown", raw, reason: "A04_FRONT_MATTER_PRESERVED" },
    });
    warnings.push({
      severity: "WARNING",
      code: "A04_FRONT_MATTER_PRESERVED",
      path: "L1",
      message: warningMessage("A04_FRONT_MATTER_PRESERVED"),
    });
    lineOffset = (fm[0].match(/\n/g) ?? []).length;
    text = text.slice(fm[0].length);
  }

  const env: Env = {};
  const tokens = md.parse(text, env);
  const converter = new Converter(tokens, lineOffset);
  const blocks = converter.blocks();
  warnings.push(...converter.warnings);
  const references = env.references ? Object.keys(env.references).length : 0;
  if (converter.syntaxNormalized || references > 0) {
    warnings.push({
      severity: "INFO",
      code: "A04_SYNTAX_NORMALIZED",
      path: "",
      message: warningMessage("A04_SYNTAX_NORMALIZED"),
    });
  }

  const raw: Document = {
    schema_version: 1,
    doc: { type: "doc", content: [...lead, ...blocks] },
    asset_ids: [],
  };
  const document = normalizeDocument(raw);
  const violations = validateDocument(document);
  if (violations.length > 0) {
    throw new ConverterError("A04_DOCUMENT_INVALID", "The Markdown produced a document that violates the catalog", {
      violations,
    });
  }
  return { document, warnings };
}
