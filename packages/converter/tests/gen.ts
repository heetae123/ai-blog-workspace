/** Seeded random Document generator for round-trip tests (catalog-valid, loss-free constructs only). */
import type { Document, Mark, Node } from "../src/types.js";
import { collectAssetIds } from "../src/normalize.js";

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLAIN = [
  "hello",
  "world foo",
  "한글 문장입니다",
  "a_b",
  "snake_case_word",
  "_lead",
  "trail_",
  "*star*",
  "**dbl**",
  "1. not a list",
  "2) paren",
  "# hash",
  "> quote",
  "- dash",
  "+ plus",
  "-",
  "---",
  "===",
  "[x](y)",
  "[^1]",
  "https://example.com/a_b",
  "mailto:a@b.co",
  "`tick`",
  "$5 and $6",
  "price $",
  "a|b",
  "<b>x</b>",
  "&amp; &copy; & &x",
  "tilde~ ~~no~~",
  "back\\slash\\",
  "```fence",
  "~~~",
  "![alt](x)",
  "end #",
  "100%",
  "a:b //c",
  "tab\there",
  "emoji 😀 text",
];
const WORD = ["bold", "한글", "word123", "two words", "x", "Alpha"];
const HREFS = [
  "https://example.com",
  "https://example.com/a(b)c",
  "https://example.com/a%20b",
  "https://example.com/한글?q=1&r=2",
  "mailto:a@b.co",
  "#section",
  "https://example.com/a_b_c",
];

type R = () => number;
const pick = <T>(r: R, list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;

function genMarks(r: R): Mark[] {
  const roll = r();
  if (roll < 0.5) return [];
  if (roll < 0.62) return [{ type: "bold" }];
  if (roll < 0.72) return [{ type: "italic" }];
  if (roll < 0.78) return [{ type: "strike" }];
  if (roll < 0.84) return [{ type: "bold" }, { type: "italic" }];
  if (roll < 0.9) return [{ type: "code" }];
  const link: Mark = { type: "link", attrs: { href: pick(r, HREFS), title: r() < 0.3 ? 'a "t"' : null } };
  return r() < 0.7 ? [link] : [link, { type: "bold" }];
}

export function genInline(r: R, allowBreak = true): Node[] {
  const n = 1 + Math.floor(r() * 4);
  const out: Node[] = [];
  let afterMath = false;
  for (let i = 0; i < n; i++) {
    const kind = r();
    if (kind < 0.08) {
      out.push({ type: "mathInline", attrs: { latex: pick(r, ["x^2", "\\frac{a}{b}", "a+b", "\\alpha_1"]) } });
      afterMath = true;
      continue;
    }
    if (kind < 0.14 && allowBreak && out.length > 0 && i < n - 1) {
      out.push({ type: "hardBreak" });
      continue;
    }
    const marks = genMarks(r);
    const plain = marks.length === 0 || marks.some((m) => m.type === "code");
    let text = plain ? pick(r, PLAIN) : pick(r, WORD);
    if (marks.some((m) => m.type === "code")) text = pick(r, ["code", "a`b", "``x", " pad ", "x|y", "$v"]);
    if (afterMath && /^[0-9]/.test(text)) text = ` ${text}`;
    afterMath = false;
    const node: Node = { type: "text", text };
    if (marks.length > 0) node.marks = marks;
    // Known limit: bold+italic runs directly adjacent to other marked runs can be ambiguous in CommonMark.
    const prev = out[out.length - 1];
    const dual = (x: Node | undefined): boolean => (x?.marks ?? []).length === 2 && x?.marks?.[0]?.type !== "link";
    if (prev && (dual(prev) || dual(node)) && (prev.marks?.length ?? 0) + (node.marks?.length ?? 0) > 0 && prev.type === "text") {
      out.push({ type: "text", text: " " });
    }
    out.push(node);
    if (i < n - 1 && r() < 0.5) out.push({ type: "text", text: " " });
  }
  return out;
}

const UUIDS = ["0b1c2d3e-0000-4000-8000-000000000001", "0b1c2d3e-0000-4000-8000-000000000002", "0b1c2d3e-0000-4000-8000-000000000003"];

function para(r: R): Node {
  return { type: "paragraph", content: genInline(r) };
}

function genList(r: R, depth: number): Node {
  const kind = r();
  const items = 1 + Math.floor(r() * 3);
  const content: Node[] = [];
  for (let i = 0; i < items; i++) {
    const blocks: Node[] = [para(r)];
    if (depth < 2 && r() < 0.35) blocks.push(genList(r, depth + 1));
    if (r() < 0.12) blocks.push(para(r));
    if (r() < 0.08) blocks.push({ type: "codeBlock", attrs: { language: null }, content: [{ type: "text", text: "x = 1" }] });
    if (kind < 0.25) content.push({ type: "taskItem", attrs: { checked: r() < 0.5 }, content: blocks });
    else content.push({ type: "listItem", content: blocks });
  }
  if (kind < 0.25) return { type: "taskList", content };
  if (kind < 0.6) return { type: "bulletList", content };
  return { type: "orderedList", attrs: { start: pick(r, [1, 1, 3, 9, 10]) }, content };
}

function genTable(r: R): Node {
  const cols = 1 + Math.floor(r() * 3);
  const rows = 1 + Math.floor(r() * 3);
  const aligns = Array.from({ length: cols }, () => pick(r, [null, "left", "center", "right"] as const));
  const content: Node[] = [];
  for (let ri = 0; ri < rows; ri++) {
    const cells: Node[] = [];
    for (let ci = 0; ci < cols; ci++) {
      const inline = r() < 0.15 ? [] : genInline(r, true);
      const p: Node = { type: "paragraph" };
      if (inline.length > 0) p.content = inline;
      cells.push({ type: ri === 0 ? "tableHeader" : "tableCell", attrs: { align: aligns[ci] }, content: [p] });
    }
    content.push({ type: "tableRow", content: cells });
  }
  return { type: "table", content };
}

export function genBlock(r: R, depth = 0): Node {
  const k = r();
  if (k < 0.25) return para(r);
  if (k < 0.35) return { type: "heading", attrs: { level: 1 + Math.floor(r() * 6) }, content: genInline(r, false) };
  if (k < 0.5) return genList(r, 0);
  if (k < 0.58 && depth < 2) return { type: "blockquote", content: [genBlock(r, depth + 1), ...(r() < 0.4 ? [genBlock(r, depth + 1)] : [])] };
  if (k < 0.64 && depth < 2) {
    return { type: "callout", attrs: { kind: pick(r, ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) }, content: [genBlock(r, depth + 1)] };
  }
  if (k < 0.72) {
    const code = pick(r, ["const a = 1;", "line1\n\nline3", "```\nnested\n```", "  indented\n\ttab", "", "a\n"]);
    const n: Node = { type: "codeBlock", attrs: { language: pick(r, [null, "js", "c++", "py"]) } };
    if (code) n.content = [{ type: "text", text: code }];
    return n;
  }
  if (k < 0.76) return { type: "horizontalRule" };
  if (k < 0.82) {
    const external = r() < 0.4;
    return {
      type: "image",
      attrs: external
        ? { asset_id: null, src: "https://example.com/i.png", alt: pick(r, ["", "alt [x]", "한글 대체"]), title: r() < 0.3 ? "T" : null }
        : { asset_id: pick(r, UUIDS), src: null, alt: pick(r, ["", "alt"]), title: null },
    };
  }
  if (k < 0.85) return { type: "attachment", attrs: { asset_id: pick(r, UUIDS), name: pick(r, ["report.pdf", "한글 파일.docx", "a]b[c.txt"]) } };
  if (k < 0.92) return genTable(r);
  if (k < 0.95) return { type: "mathBlock", attrs: { latex: pick(r, ["x^2", "a\n\nb", "\\begin{aligned}a&=b\\end{aligned}"]) } };
  if (k < 0.98) return { type: "mermaid", attrs: { code: "graph TD\n  A-->B" } };
  return para(r);
}

export function genDocument(seed: number): Document {
  const r = rng(seed);
  const n = 1 + Math.floor(r() * 6);
  const content: Node[] = [];
  for (let i = 0; i < n; i++) content.push(genBlock(r));
  const doc: Node = { type: "doc", content };
  return { schema_version: 1, doc, asset_ids: collectAssetIds(doc) };
}
