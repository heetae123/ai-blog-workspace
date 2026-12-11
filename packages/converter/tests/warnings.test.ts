import { describe, expect, it } from "vitest";
import { convert } from "../src/index.js";
import type { ConversionRequest, Document, MarkType, Node, Warning } from "../src/index.js";
import { deepFreeze, schemaErrors } from "./helpers.js";

const ID1 = "0b1c2d3e-0000-4000-8000-000000000001";
const P = (...content: Node[]): Node => ({ type: "paragraph", content });
const T = (text: string, ...marks: string[]): Node => (marks.length ? { type: "text", text, marks: marks.map((type) => ({ type: type as MarkType })) } : { type: "text", text });
const wrap = (...content: Node[]): Document => ({ schema_version: 1, doc: { type: "doc", content }, asset_ids: [] });

const SEVERITY: Record<string, string> = {
  A04_SYNTAX_NORMALIZED: "INFO",
  A04_IMAGE_BLOCKIFIED: "INFO",
  A04_RAW_HTML_PRESERVED: "WARNING",
  A04_INLINE_HTML_AS_TEXT: "WARNING",
  A04_FRONT_MATTER_PRESERVED: "WARNING",
  A04_FOOTNOTE_UNSUPPORTED: "WARNING",
  A04_EXTERNAL_IMAGE_LINKED: "WARNING",
  A04_IMAGE_SRC_REMOVED: "WARNING",
  A04_LINK_REMOVED: "WARNING",
  A04_UNDERLINE_DROPPED: "WARNING",
  A04_HARD_BREAK_DROPPED: "WARNING",
  A04_TABLE_CELL_FLATTENED: "WARNING",
  A04_WHITESPACE_NORMALIZED: "INFO",
  A04_RAW_HTML_AS_CODE: "WARNING",
  A04_ASSET_PATH_MISSING: "BLOCKING",
};

const md = (markdown: string): Warning[] => convert({ source: "MARKDOWN", target: "JSON", markdown }).warnings;
const json = (document: Document, extra: Partial<ConversionRequest> = {}): Warning[] =>
  convert({ source: "JSON", target: "MARKDOWN", document, ...extra }).warnings;
const brief = (w: Warning[]): string[] => w.map((x) => `${x.severity}:${x.code}@${x.path}`);

describe("A04-R03 loss levels: Markdown -> JSON (MODULE_CONTRACTS 9.3 table)", () => {
  const cases: [string, string, string[]][] = [
    ["setext heading", "Title\n=====\n", ["INFO:A04_SYNTAX_NORMALIZED@"]],
    ["* and + bullets", "* a\n+ b\n", ["INFO:A04_SYNTAX_NORMALIZED@"]],
    ["indented code", "para\n\n    code\n", ["INFO:A04_SYNTAX_NORMALIZED@"]],
    ["reference link", "[a][r]\n\n[r]: https://example.com\n", ["INFO:A04_SYNTAX_NORMALIZED@"]],
    ["bare URL", "see https://example.com now\n", ["INFO:A04_SYNTAX_NORMALIZED@"]],
    ["image inside a paragraph", "a ![x](asset://" + ID1 + ") b\n", ["INFO:A04_IMAGE_BLOCKIFIED@L1"]],
    ["raw HTML block", "<div>x</div>\n", ["WARNING:A04_RAW_HTML_PRESERVED@L1"]],
    ["inline HTML", "a <b>x</b>\n", ["WARNING:A04_INLINE_HTML_AS_TEXT@L1"]],
    ["front matter", "---\ntitle: x\n---\n\nbody\n", ["WARNING:A04_FRONT_MATTER_PRESERVED@L1"]],
    ["footnote", "a[^1]\n\n[^1]: n\n", ["WARNING:A04_FOOTNOTE_UNSUPPORTED@L1", "WARNING:A04_FOOTNOTE_UNSUPPORTED@L3"]],
    ["external image", "![x](https://example.com/a.png)\n", ["WARNING:A04_EXTERNAL_IMAGE_LINKED@L1"]],
    ["data: image", "![x](data:image/png;base64,AA)\n", ["WARNING:A04_IMAGE_SRC_REMOVED@L1"]],
    ["relative image", "![x](a.png)\n", ["WARNING:A04_IMAGE_SRC_REMOVED@L1"]],
    ["javascript: link", "[x](javascript:alert(1))\n", ["WARNING:A04_LINK_REMOVED@L1"]],
    ["relative link", "\n[x](docs/a.md)\n", ["WARNING:A04_LINK_REMOVED@L2"]],
    ["data: link", "[x](data:text/html,AA)\n", ["WARNING:A04_LINK_REMOVED@L1"]],
    ["file: link", "[x](file:///etc/passwd)\n", ["WARNING:A04_LINK_REMOVED@L1"]],
    ["clean document", "# a\n\n- b\n", []],
  ];
  for (const [name, markdown, expected] of cases) {
    it(name, () => {
      expect(brief(md(markdown))).toEqual(expected);
    });
  }

  it("never reports more than one SYNTAX_NORMALIZED per document", () => {
    const w = md("T\n=\n\n* a\n\n    code\n\nhttps://example.com\n");
    expect(w.filter((x) => x.code === "A04_SYNTAX_NORMALIZED")).toHaveLength(1);
  });

  it("uses L<line> paths that match the Warning schema, including after front matter", () => {
    const w = md("---\na: b\n---\n\ntext\n\n[x](javascript:1)\n");
    expect(w.map((x) => x.path)).toEqual(["L1", "L7"]);
    for (const x of w) expect(schemaErrors("Warning.json", x)).toBeNull();
  });

  it("keeps the text of removed links and images (alt) and drops the target", () => {
    const r = convert({ source: "MARKDOWN", target: "MARKDOWN", markdown: "[열기](javascript:alert(1)) ![대체](a.png)\n" });
    expect(r.content).toBe("열기 대체\n");
  });
});

describe("A04-R03 loss levels: JSON -> Markdown", () => {
  it("UNDERLINE_DROPPED (WARNING) keeps the text", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", document: wrap(P(T("a "), T("밑줄", "underline"), T(" b"))) });
    expect(brief(r.warnings)).toEqual(["WARNING:A04_UNDERLINE_DROPPED@/doc/content/0/content/1"]);
    expect(r.content).toBe("a 밑줄 b\n");
    expect(r.blocked).toBe(false);
  });

  it("HARD_BREAK_DROPPED (WARNING) turns a heading break into a space", () => {
    const doc = wrap({ type: "heading", attrs: { level: 2 }, content: [T("a"), { type: "hardBreak" }, T("b")] });
    const r = convert({ source: "JSON", target: "MARKDOWN", document: doc });
    expect(brief(r.warnings)).toEqual(["WARNING:A04_HARD_BREAK_DROPPED@/doc/content/0/content/1"]);
    expect(r.content).toBe("## a b\n");
  });

  it("TABLE_CELL_FLATTENED (WARNING) joins paragraphs with <br>", () => {
    const cell = (type: string, ...p: Node[]): Node => ({ type, attrs: { align: null }, content: p });
    const doc = wrap({ type: "table", content: [{ type: "tableRow", content: [cell("tableHeader", P(T("h")))] }, { type: "tableRow", content: [cell("tableCell", P(T("a")), P(T("b")))] }] });
    const r = convert({ source: "JSON", target: "MARKDOWN", document: doc });
    expect(brief(r.warnings)).toEqual(["WARNING:A04_TABLE_CELL_FLATTENED@/doc/content/0/content/1/content/0"]);
    expect(r.content).toBe("| h |\n| --- |\n| a<br>b |\n");
  });

  it("WHITESPACE_NORMALIZED (INFO) for empty paragraphs and boundary spaces", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", document: wrap(P(T("a")), { type: "paragraph" }, { type: "paragraph" }, P(T(" 굵게 ", "bold"), T("끝"))) });
    expect(brief(r.warnings)).toEqual([
      "INFO:A04_WHITESPACE_NORMALIZED@/doc/content/1",
      "INFO:A04_WHITESPACE_NORMALIZED@/doc/content/2",
      "INFO:A04_WHITESPACE_NORMALIZED@/doc/content/3",
    ]);
    expect(r.content).toBe("a\n\n**굵게** 끝\n");
  });

  it("no warnings for a lossless document (HTML target never warns)", () => {
    const doc = wrap(P(T("a", "underline")), { type: "heading", attrs: { level: 1 }, content: [T("x"), { type: "hardBreak" }, T("y")] });
    expect(convert({ source: "JSON", target: "HTML", document: doc }).warnings).toEqual([]);
  });
});

describe("A04-R03 GITHUB_REPOSITORY_VIEW losses", () => {
  const raw: Node = { type: "unsupportedBlock", attrs: { format: "html", raw: "<div>x</div>", reason: "A04_RAW_HTML_PRESERVED" } };

  it("RAW_HTML_AS_CODE (WARNING): html becomes a code block only in this profile", () => {
    const github = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", document: wrap(raw) });
    expect(brief(github.warnings)).toEqual(["WARNING:A04_RAW_HTML_AS_CODE@/doc/content/0"]);
    expect(github.content).toBe("```html\n<div>x</div>\n```\n");
    const plain = convert({ source: "JSON", target: "MARKDOWN", document: wrap(raw) });
    expect(plain.warnings).toEqual([]);
    expect(plain.content).toBe("<div>x</div>\n");
  });

  it("ASSET_PATH_MISSING (BLOCKING) omits all output and sets blocked", () => {
    const doc = wrap({ type: "image", attrs: { asset_id: ID1, src: null, alt: "a", title: null } });
    doc.asset_ids = [ID1];
    const r = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: {}, document: doc });
    expect(r.blocked).toBe(true);
    expect(brief(r.warnings)).toEqual(["BLOCKING:A04_ASSET_PATH_MISSING@/doc/content/0"]);
    for (const key of ["document", "content", "output_hash"]) expect(r).not.toHaveProperty(key);
    expect(schemaErrors("ConversionResult.json", r)).toBeNull();
  });

  it("a BLOCKING warning wins over other warnings; WARNING alone never blocks", () => {
    const doc = wrap(P(T("u", "underline")), { type: "attachment", attrs: { asset_id: ID1, name: "a" } });
    doc.asset_ids = [ID1];
    const blocked = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", document: doc });
    expect(blocked.blocked).toBe(true);
    expect(blocked.warnings.map((w) => w.severity).sort()).toEqual(["BLOCKING", "WARNING"]);
    const ok = convert({ source: "JSON", target: "MARKDOWN", document: wrap(P(T("u", "underline"))) });
    expect(ok.blocked).toBe(false);
    expect(ok.output_hash).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("A04-R03 the source is never changed", () => {
  it("does not mutate a frozen input Document for any target", () => {
    const draft = wrap(P(T(" a ", "bold"), T("u", "underline")), { type: "paragraph" }, { type: "image", attrs: { asset_id: ID1, src: null, alt: "x", title: null } });
    draft.asset_ids = [ID1];
    const doc = deepFreeze(draft);
    for (const target of ["JSON", "MARKDOWN", "HTML"] as const) {
      expect(() => convert({ source: "JSON", target, document: doc as Document })).not.toThrow();
    }
  });

  it("returns an independent copy (mutating the result does not touch the input)", () => {
    const doc = wrap(P(T("a")));
    const before = JSON.stringify(doc);
    const r = convert({ source: "JSON", target: "JSON", document: doc });
    (r.document as Document).doc.content = [];
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("a failed conversion throws instead of returning partial output", () => {
    expect(() => convert({ source: "JSON", target: "MARKDOWN", document: wrap({ type: "iframe" }) })).toThrow();
  });

  it("every warning matches Warning.json and all codes have a fixed severity", () => {
    const inputs = ["T\n=\n", "<div>x</div>\n\na <b>x</b>\n", "---\na: b\n---\n", "a[^1]\n", "![x](https://e.com/a.png) ![y](a.png) [z](javascript:1)\n"];
    const seen = new Set<string>();
    for (const m of inputs) {
      for (const w of md(m)) {
        expect(schemaErrors("Warning.json", w)).toBeNull();
        expect(SEVERITY[w.code]).toBe(w.severity);
        expect(w.message.length).toBeGreaterThan(0);
        seen.add(w.code);
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(7);
  });
});
