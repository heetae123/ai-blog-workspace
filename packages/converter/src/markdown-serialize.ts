/** Document -> Markdown (MODULE_CONTRACTS.md 9.2 one canonical form, 9.3 loss levels). */
import { warningMessage } from "./messages.js";
import { normalizeDocument } from "./normalize.js";
import type { Document, Mark, Node, Profile, Warning } from "./types.js";

export interface SerializeOptions {
  profile: Profile;
  assetPaths?: Record<string, string>;
}

export interface SerializeResult {
  content: string | null;
  warnings: Warning[];
}

const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);

function ptr(base: string, ...parts: (string | number)[]): string {
  return base + parts.map((p) => `/${p}`).join("");
}

/** Loss analysis on the ORIGINAL document so every path points into the source. */
function analyze(doc: Document, opts: SerializeOptions): Warning[] {
  const out: Warning[] = [];
  const github = opts.profile === "GITHUB_REPOSITORY_VIEW";
  const paths = opts.assetPaths ?? {};
  const walk = (node: Node, p: string, parent: Node | null): void => {
    switch (node.type) {
      case "text":
        if ((node.marks ?? []).some((m) => m.type === "underline")) {
          out.push({ severity: "WARNING", code: "A04_UNDERLINE_DROPPED", path: p, message: warningMessage("A04_UNDERLINE_DROPPED") });
        }
        break;
      case "hardBreak":
        if (parent?.type === "heading") {
          out.push({ severity: "WARNING", code: "A04_HARD_BREAK_DROPPED", path: p, message: warningMessage("A04_HARD_BREAK_DROPPED") });
        }
        break;
      case "tableHeader":
      case "tableCell":
        if ((node.content ?? []).length > 1) {
          out.push({ severity: "WARNING", code: "A04_TABLE_CELL_FLATTENED", path: p, message: warningMessage("A04_TABLE_CELL_FLATTENED") });
        }
        break;
      case "unsupportedBlock":
        if (github && node.attrs?.format === "html") {
          out.push({ severity: "WARNING", code: "A04_RAW_HTML_AS_CODE", path: p, message: warningMessage("A04_RAW_HTML_AS_CODE") });
        }
        break;
      case "image":
      case "attachment": {
        const id = node.attrs?.asset_id;
        if (github && typeof id === "string" && paths[id.toLowerCase()] === undefined && paths[id] === undefined) {
          out.push({ severity: "BLOCKING", code: "A04_ASSET_PATH_MISSING", path: p, message: warningMessage("A04_ASSET_PATH_MISSING") });
        }
        break;
      }
      default:
        break;
    }
    (node.content ?? []).forEach((c, i) => walk(c, ptr(p, "content", i), node));
  };
  walk(doc.doc, "/doc", null);
  return out;
}

/** A list can directly follow a paragraph line only if it may interrupt a paragraph (CommonMark 5.2). */
function canInterrupt(list: Node): boolean {
  if (!LIST_TYPES.has(list.type)) return false;
  if (list.type === "orderedList" && Number(list.attrs?.start ?? 1) !== 1) return false;
  const head = list.content?.[0]?.content?.[0];
  if (list.type === "taskList") return true;
  return head !== undefined && (head.content?.length ?? 0) > 0;
}

function isWord(ch: string | undefined): boolean {
  return ch !== undefined && ch !== "" && /[\p{L}\p{N}]/u.test(ch);
}

interface EscapeCtx {
  table: boolean;
  link: boolean;
}

export function escapeText(text: string, ctx: EscapeCtx): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    switch (c) {
      case "\\":
      case "`":
      case "*":
      case "[":
      case "]":
      case "<":
      case "~":
      case "$":
        out += `\\${c}`;
        break;
      case "_":
        out += isWord(text[i - 1]) && isWord(text[i + 1]) ? c : "\\_";
        break;
      case "&":
        out += /^&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/.test(text.slice(i)) ? "\\&" : c;
        break;
      case "|":
        out += ctx.table ? "\\|" : c;
        break;
      case ":":
        out +=
          !ctx.link && (text.startsWith("//", i + 1) || text.slice(0, i).toLowerCase().endsWith("mailto"))
            ? "\\:"
            : c;
        break;
      default:
        out += c;
    }
  }
  return out;
}

function escapeLineStart(line: string): string {
  if (/^(?:#{1,6}(?:\s|$)|>|[-+](?:\s|$)|-+\s*$|=+\s*$)/.test(line)) return `\\${line}`;
  const m = /^(\d{1,9})([.)])(?:\s|$)/.exec(line);
  if (m) return `${m[1]}\\${line.slice((m[1] as string).length)}`;
  return line;
}

function formatDest(dest: string): string {
  if (dest.length > 0 && !/[\s()<>\\]/.test(dest)) return dest;
  return `<${dest.replace(/[<>\\]/g, (c) => `\\${c}`)}>`;
}

function formatTitle(title: string | null | undefined): string {
  if (title === null || title === undefined || title === "") return "";
  return ` "${title.replace(/\r?\n/g, " ").replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

function codeSpan(text: string, table: boolean): string {
  const runs = new Set<number>();
  for (const m of text.matchAll(/`+/g)) runs.add(m[0].length);
  let n = 1;
  while (runs.has(n)) n++;
  const fence = "`".repeat(n);
  const pad = text.startsWith("`") || text.endsWith("`") || (/^ .* $|^ $/.test(text) && text.trim() !== "") ? " " : "";
  const body = table ? text.replace(/\|/g, "\\|") : text;
  return `${fence}${pad}${body}${pad}${fence}`;
}

function fenceFor(content: string): string {
  let longest = 0;
  for (const m of content.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

function markKey(m: Mark): string {
  return m.type === "link" ? `link:${JSON.stringify(m.attrs ?? {})}` : m.type;
}

function nodeHasMark(n: Node, key: string): boolean {
  return n.type === "text" && (n.marks ?? []).some((m) => m.type !== "code" && markKey(m) === key);
}

function indentLines(text: string, pad: string): string {
  return text
    .split("\n")
    .map((l) => (l.length > 0 ? pad + l : l))
    .join("\n");
}

class Serializer {
  private opts: SerializeOptions;

  constructor(opts: SerializeOptions) {
    this.opts = opts;
  }

  private assetDest(id: string): string {
    const lower = id.toLowerCase();
    if (this.opts.profile === "GITHUB_REPOSITORY_VIEW") {
      const path = this.opts.assetPaths?.[lower] ?? this.opts.assetPaths?.[id] ?? "";
      return path.replace(/[%#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
    }
    return `asset://${lower}`;
  }

  // ------------------------------------------------------------------ inline
  inline(nodes: Node[], mode: "paragraph" | "heading" | "cell"): string {
    let out = "";
    let stack: Mark[] = [];
    const table = mode === "cell";
    const close = (to: number): void => {
      while (stack.length > to) {
        const m = stack.pop() as Mark;
        if (m.type === "link") {
          const a = (m.attrs ?? {}) as Record<string, unknown>;
          out += `](${formatDest(String(a.href))}${formatTitle(typeof a.title === "string" ? a.title : null)})`;
        } else out += m.type === "bold" ? "**" : m.type === "italic" ? "*" : "~~";
      }
    };
    const open = (m: Mark): void => {
      stack.push(m);
      out += m.type === "link" ? "[" : m.type === "bold" ? "**" : m.type === "italic" ? "*" : "~~";
    };
    for (const [idx, n] of nodes.entries()) {
      if (n.type === "text") {
        const marks = (n.marks ?? []).filter((m) => m.type !== "underline");
        if (marks.some((m) => m.type === "code")) {
          close(0);
          out += codeSpan(n.text as string, table);
          continue;
        }
        const keys = new Set(marks.map(markKey));
        let common = 0;
        while (common < stack.length && keys.has(markKey(stack[common] as Mark))) common++;
        // A link must stay outermost so that emphasis delimiters never follow a closing ")".
        if (marks.some((m) => m.type === "link") && !stack.some((m) => m.type === "link")) common = 0;
        close(common);
        // Open the marks that last longest first so that later transitions need fewer delimiters.
        const fresh = marks.filter((m) => !stack.some((o) => markKey(o) === markKey(m)));
        const runEnd = (m: Mark): number => {
          let j = idx + 1;
          while (j < nodes.length && nodeHasMark(nodes[j] as Node, markKey(m))) j++;
          return j;
        };
        fresh.sort((a, b) => (b.type === "link" ? 1e9 : runEnd(b)) - (a.type === "link" ? 1e9 : runEnd(a)));
        for (const m of fresh) open(m);
        out += escapeText(n.text as string, { table, link: stack.some((m) => m.type === "link") });
      } else if (n.type === "hardBreak") {
        close(0);
        out += mode === "cell" ? "<br>" : mode === "heading" ? " " : "\\\n";
      } else if (n.type === "mathInline") {
        close(0);
        let latex = String(n.attrs?.latex ?? "");
        let res = "";
        let slashes = 0;
        for (const ch of latex) {
          if (ch === "\\") {
            slashes++;
            res += ch;
            continue;
          }
          if (ch === "$" && slashes % 2 === 0) res += "\\";
          slashes = 0;
          res += ch;
        }
        latex = res;
        if (slashes % 2 === 1) latex = latex.slice(0, -1);
        out += latex.length > 0 ? `$${latex}$` : "";
      }
    }
    close(0);
    stack = [];
    return out;
  }

  private paragraphText(node: Node): string {
    return this.inline(node.content ?? [], "paragraph")
      .split("\n")
      .map(escapeLineStart)
      .join("\n");
  }

  // ------------------------------------------------------------------ blocks
  blocks(nodes: Node[], tightFirst = false): string {
    const parts: string[] = [];
    const seps: string[] = [];
    let prevBullet: string | null = null;
    let prevDelim: string | null = null;
    nodes.forEach((n, idx) => {
      let text: string;
      if (n.type === "bulletList" || n.type === "taskList") {
        const marker = prevBullet === "-" ? "*" : "-";
        text = this.list(n, marker, ".");
        prevBullet = marker;
        prevDelim = null;
      } else if (n.type === "orderedList") {
        const delim = prevDelim === "." ? ")" : ".";
        text = this.list(n, "-", delim);
        prevDelim = delim;
        prevBullet = null;
      } else {
        text = this.block(n);
        prevBullet = null;
        prevDelim = null;
      }
      if (text === "" && n.type === "paragraph") return;
      if (parts.length > 0) {
        const prev = nodes[idx - 1];
        seps.push(tightFirst && parts.length === 1 && prev?.type === "paragraph" && LIST_TYPES.has(n.type) ? "\n" : "\n\n");
      }
      parts.push(text);
    });
    let out = parts[0] ?? "";
    for (let k = 1; k < parts.length; k++) out += (seps[k - 1] as string) + (parts[k] as string);
    return out;
  }

  private quote(text: string): string {
    if (text === "") return ">";
    return text
      .split("\n")
      .map((l) => (l.length > 0 ? `> ${l}` : ">"))
      .join("\n");
  }

  private list(node: Node, marker: string, delim: string): string {
    const items = node.content ?? [];
    const ordered = node.type === "orderedList";
    const start = Number(node.attrs?.start ?? 1);
    const loose = items.some((it) => {
      const kids = it.content ?? [];
      return kids.length > 2 || (kids.length === 2 && !canInterrupt(kids[1] as Node));
    });
    const rendered = items.map((item, idx) => {
      const kids = item.content ?? [];
      const head = kids[0] as Node;
      let first = head.type === "paragraph" ? this.paragraphText(head) : this.block(head);
      if (node.type === "taskList") {
        const box = item.attrs?.checked === true ? "[x]" : "[ ]";
        first = first === "" ? box : `${box} ${first}`;
      }
      const lead = ordered ? `${start + idx}${delim}` : marker;
      const width = lead.length + 1;
      const rest = this.blocks(kids.slice(1));
      const tight = kids.length > 1 && canInterrupt(kids[1] as Node);
      let body: string;
      if (first === "") body = rest === "" ? "" : `\n${rest}`;
      else if (rest === "") body = first;
      else body = `${first}${tight ? "\n" : "\n\n"}${rest}`;
      const indented = indentLines(body, " ".repeat(width));
      if (first === "") return rest === "" ? lead : `${lead}${indented}`;
      return `${lead} ${indented.slice(width)}`;
    });
    return rendered.join(loose ? "\n\n" : "\n");
  }

  private block(n: Node): string {
    switch (n.type) {
      case "paragraph":
        return this.paragraphText(n);
      case "heading": {
        const level = Number(n.attrs?.level ?? 1);
        let text = this.inline(n.content ?? [], "heading");
        text = text.replace(/(^|\s)(#+)$/, "$1\\$2");
        return text === "" ? "#".repeat(level) : `${"#".repeat(level)} ${text}`;
      }
      case "blockquote":
        return this.quote(this.blocks(n.content ?? []));
      case "callout": {
        const kids = n.content ?? [];
        const inner = this.blocks(kids);
        const lines = [`[!${String(n.attrs?.kind)}]`];
        if (inner !== "") {
          if (kids[0]?.type !== "paragraph") lines.push("");
          lines.push(...inner.split("\n"));
        }
        return lines.map((l) => (l.length > 0 ? `> ${l}` : ">")).join("\n");
      }
      case "codeBlock": {
        const code = (n.content ?? []).map((c) => c.text ?? "").join("");
        const fence = fenceFor(code);
        const lang = typeof n.attrs?.language === "string" ? n.attrs.language : "";
        return code.length > 0 ? `${fence}${lang}\n${code}\n${fence}` : `${fence}${lang}\n${fence}`;
      }
      case "horizontalRule":
        return "---";
      case "image": {
        const a = (n.attrs ?? {}) as Record<string, unknown>;
        const dest = typeof a.asset_id === "string" ? this.assetDest(a.asset_id) : String(a.src);
        const alt = String(a.alt ?? "").replace(/\r?\n/g, " ").replace(/[\\[\]]/g, (c) => `\\${c}`);
        return `![${alt}](${formatDest(dest)}${formatTitle(typeof a.title === "string" ? a.title : null)})`;
      }
      case "attachment": {
        const a = (n.attrs ?? {}) as Record<string, unknown>;
        const name = escapeText(String(a.name), { table: false, link: true });
        return `[${name}](${formatDest(this.assetDest(String(a.asset_id)))} "attachment")`;
      }
      case "table":
        return this.table(n);
      case "mathBlock":
        return `$$\n${String(n.attrs?.latex)}\n$$`;
      case "mermaid": {
        const code = String(n.attrs?.code);
        const fence = fenceFor(code);
        return `${fence}mermaid\n${code}\n${fence}`;
      }
      case "unsupportedBlock": {
        const raw = String(n.attrs?.raw);
        if (n.attrs?.format === "html" && this.opts.profile === "GITHUB_REPOSITORY_VIEW") {
          return `${fenceFor(raw)}html\n${raw}\n${fenceFor(raw)}`;
        }
        return raw;
      }
      default:
        return "";
    }
  }

  private table(n: Node): string {
    const rows = n.content ?? [];
    const lines: string[] = [];
    const aligns = ((rows[0]?.content ?? []) as Node[]).map((c) => (typeof c.attrs?.align === "string" ? c.attrs.align : null));
    rows.forEach((row, ri) => {
      const cells = (row.content ?? []).map((cell) => {
        const paras = cell.content ?? [];
        return paras.map((p) => this.inline(p.content ?? [], "cell")).join("<br>");
      });
      lines.push(`| ${cells.join(" | ")} |`);
      if (ri === 0) {
        lines.push(
          `| ${aligns.map((a) => (a === "left" ? ":---" : a === "center" ? ":---:" : a === "right" ? "---:" : "---")).join(" | ")} |`,
        );
      }
    });
    return lines.join("\n");
  }
}

export function serializeMarkdown(original: Document, opts: SerializeOptions): SerializeResult {
  const warnings = analyze(original, opts);
  const whitespace: string[] = [];
  const normalized = normalizeDocument(original, {
    onWhitespaceChange: (p) => {
      if (!whitespace.includes(p)) whitespace.push(p);
    },
  });
  for (const p of whitespace) {
    warnings.push({
      severity: "INFO",
      code: "A04_WHITESPACE_NORMALIZED",
      path: p,
      message: warningMessage("A04_WHITESPACE_NORMALIZED"),
    });
  }
  if (warnings.some((w) => w.severity === "BLOCKING")) return { content: null, warnings };
  const body = new Serializer(opts).blocks(normalized.doc.content ?? []);
  return { content: body === "" ? "" : `${body}\n`, warnings };
}
