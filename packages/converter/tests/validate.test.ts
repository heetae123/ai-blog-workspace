import { describe, expect, it } from "vitest";
import { ConverterError, convert, validateDocument } from "../src/index.js";
import type { Document, Node } from "../src/index.js";

const P = (text: string): Node => ({ type: "paragraph", content: [{ type: "text", text }] });
const wrap = (...content: Node[]): Document => ({ schema_version: 1, doc: { type: "doc", content }, asset_ids: [] });
const codes = (d: unknown): string[] => validateDocument(d).map((v) => v.code);
const ID1 = "0b1c2d3e-0000-4000-8000-000000000001";
const ID2 = "0b1c2d3e-0000-4000-8000-000000000002";

function expectError(fn: () => unknown, code: string): ConverterError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ConverterError);
    expect((e as ConverterError).code).toBe(code);
    return e as ConverterError;
  }
  throw new Error(`expected ConverterError ${code}`);
}

describe("A04-R01 catalog validation: accepted documents", () => {
  it("accepts every node of the catalog with defaults omitted", () => {
    const cell = (type: string, align: string | null = null): Node => ({ type, attrs: { align }, content: [{ type: "paragraph" }] });
    const doc = wrap(
      P("a"),
      { type: "heading", attrs: { level: 6 } },
      { type: "bulletList", content: [{ type: "listItem", content: [P("x"), { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] }] }] },
      { type: "taskList", content: [{ type: "taskItem", content: [P("t")] }] },
      { type: "blockquote", content: [P("q")] },
      { type: "callout", attrs: { kind: "CAUTION" }, content: [P("c")] },
      { type: "codeBlock", attrs: { language: "c++" }, content: [{ type: "text", text: "x" }] },
      { type: "horizontalRule" },
      { type: "image", attrs: { src: "https://example.com/a.png" } },
      { type: "table", content: [{ type: "tableRow", content: [cell("tableHeader", "left")] }, { type: "tableRow", content: [cell("tableCell", "left")] }] },
      { type: "mathBlock", attrs: { latex: "x" } },
      { type: "mermaid", attrs: { code: "graph TD" } },
      { type: "unsupportedBlock", attrs: { format: "html", raw: "<b>x</b>", reason: "A04_RAW_HTML_PRESERVED" } },
    );
    expect(validateDocument(doc)).toEqual([]);
  });

  it("accepts asset references when asset_ids is the sorted unique set", () => {
    const doc = wrap(
      { type: "image", attrs: { asset_id: ID2 } },
      { type: "attachment", attrs: { asset_id: ID1, name: "a.pdf" } },
      { type: "image", attrs: { asset_id: ID2 } },
    );
    doc.asset_ids = [ID1, ID2];
    expect(validateDocument(doc)).toEqual([]);
  });
});

describe("A04-R01 catalog validation: violations (A04_DOCUMENT_INVALID)", () => {
  const cases: [string, unknown, string][] = [
    ["non-object document", "x", "DOCUMENT_TYPE"],
    ["array document", [], "DOCUMENT_TYPE"],
    ["schema_version 2", { ...wrap(P("a")), schema_version: 2 }, "SCHEMA_VERSION"],
    ["extra top-level key", { ...wrap(P("a")), extra: 1 }, "KEY_UNKNOWN"],
    ["root is not doc", { schema_version: 1, doc: P("a"), asset_ids: [] }, "DOC_ROOT"],
    ["unknown node type", wrap({ type: "iframe" }), "NODE_UNKNOWN"],
    ["unknown node key", wrap({ ...P("a"), style: "x" } as Node), "KEY_UNKNOWN"],
    ["empty doc", wrap(), "CHILD_COUNT"],
    ["text node empty", wrap({ type: "paragraph", content: [{ type: "text", text: "" }] }), "TEXT_EMPTY"],
    ["text has attrs", wrap({ type: "paragraph", content: [{ type: "text", text: "a", attrs: {} }] }), "ATTR_UNKNOWN"],
    ["heading level 7", wrap({ type: "heading", attrs: { level: 7 } }), "ATTR_INVALID"],
    ["heading without level", wrap({ type: "heading" }), "ATTR_MISSING"],
    ["unknown attribute", wrap({ type: "paragraph", attrs: { align: "center" } }), "ATTR_UNKNOWN"],
    ["orderedList start 0", wrap({ type: "orderedList", attrs: { start: 0 }, content: [{ type: "listItem", content: [P("a")] }] }), "ATTR_INVALID"],
    ["callout bad kind", wrap({ type: "callout", attrs: { kind: "INFO" }, content: [P("a")] }), "ATTR_INVALID"],
    ["codeBlock language mermaid", wrap({ type: "codeBlock", attrs: { language: "mermaid" } }), "ATTR_INVALID"],
    ["codeBlock language with space", wrap({ type: "codeBlock", attrs: { language: "a b" } }), "ATTR_INVALID"],
    ["codeBlock text with marks", wrap({ type: "codeBlock", content: [{ type: "text", text: "a", marks: [{ type: "bold" }] }] }), "MARK_NOT_ALLOWED"],
    ["image with both asset_id and src", wrap({ type: "image", attrs: { asset_id: ID1, src: "https://a.co/x.png" } }), "IMAGE_SOURCE"],
    ["image with neither", wrap({ type: "image", attrs: { alt: "x" } }), "IMAGE_SOURCE"],
    ["image data: src", wrap({ type: "image", attrs: { src: "data:image/png;base64,AA" } }), "ATTR_INVALID"],
    ["image javascript: src", wrap({ type: "image", attrs: { src: "javascript:alert(1)" } }), "ATTR_INVALID"],
    ["image relative src", wrap({ type: "image", attrs: { src: "/a.png" } }), "ATTR_INVALID"],
    ["attachment without name", wrap({ type: "attachment", attrs: { asset_id: ID1 } }), "ATTR_MISSING"],
    ["attachment name too long", wrap({ type: "attachment", attrs: { asset_id: ID1, name: "x".repeat(256) } }), "ATTR_INVALID"],
    ["asset_id not a uuid", wrap({ type: "attachment", attrs: { asset_id: "nope", name: "a" } }), "ATTR_INVALID"],
    ["asset_ids missing entry", wrap({ type: "image", attrs: { asset_id: ID1 } }), "ASSET_IDS_MISMATCH"],
    ["asset_ids not an array", { ...wrap(P("a")), asset_ids: "x" }, "ASSET_IDS_TYPE"],
    ["paragraph holding a block", wrap({ type: "paragraph", content: [P("x")] }), "CHILD_NOT_ALLOWED"],
    ["listItem not starting with paragraph", wrap({ type: "bulletList", content: [{ type: "listItem", content: [{ type: "horizontalRule" }] }] }), "CHILD_NOT_ALLOWED"],
    ["bulletList holding taskItem", wrap({ type: "bulletList", content: [{ type: "taskItem", content: [P("a")] }] }), "CHILD_NOT_ALLOWED"],
    ["doc holding listItem", wrap({ type: "listItem", content: [P("a")] }), "CHILD_NOT_ALLOWED"],
    ["leaf with children", wrap({ type: "horizontalRule", content: [P("a")] }), "CHILD_NOT_ALLOWED"],
    ["content not an array", wrap({ type: "paragraph", content: "x" } as unknown as Node), "CONTENT_TYPE"],
    ["mathInline too long", wrap({ type: "paragraph", content: [{ type: "mathInline", attrs: { latex: "x".repeat(4001) } }] }), "ATTR_INVALID"],
    ["mathBlock empty", wrap({ type: "mathBlock", attrs: { latex: "" } }), "ATTR_INVALID"],
    ["mermaid too long", wrap({ type: "mermaid", attrs: { code: "x".repeat(20001) } }), "ATTR_INVALID"],
    ["unsupportedBlock bad format", wrap({ type: "unsupportedBlock", attrs: { format: "xml", raw: "x", reason: "A04_X" } }), "ATTR_INVALID"],
    ["unsupportedBlock reason not a code", wrap({ type: "unsupportedBlock", attrs: { format: "html", raw: "x", reason: "bad" } }), "ATTR_INVALID"],
  ];
  for (const [name, doc, code] of cases) {
    it(name, () => {
      expect(codes(doc)).toContain(code);
      const objectDoc = typeof doc === "object" && doc !== null && !Array.isArray(doc);
      expectError(() => convert({ source: "JSON", target: "MARKDOWN", document: doc as Document }), objectDoc ? "A04_DOCUMENT_INVALID" : "VALIDATION_FAILED");
    });
  }

  it("rejects colspan/rowspan other than 1 and a stored colwidth", () => {
    const table = (attrs: Record<string, unknown>): Node => ({
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableHeader", attrs, content: [{ type: "paragraph" }] }] }],
    });
    expect(codes(wrap(table({ colspan: 2 })))).toContain("ATTR_INVALID");
    expect(codes(wrap(table({ rowspan: 2 })))).toContain("ATTR_INVALID");
    expect(codes(wrap(table({ colwidth: [100] })))).toContain("ATTR_INVALID");
    expect(codes(wrap(table({ colspan: 1, rowspan: 1, colwidth: null })))).toEqual([]);
  });

  it("checks table shape: header row, cell types, equal widths, column alignment", () => {
    const cell = (type: string, align: string | null = null): Node => ({ type, attrs: { align }, content: [{ type: "paragraph" }] });
    const row = (...cells: Node[]): Node => ({ type: "tableRow", content: cells });
    expect(codes(wrap({ type: "table", content: [row(cell("tableCell"))] }))).toContain("TABLE_CELL_TYPE");
    expect(codes(wrap({ type: "table", content: [row(cell("tableHeader")), row(cell("tableHeader"))] }))).toContain("TABLE_CELL_TYPE");
    expect(codes(wrap({ type: "table", content: [row(cell("tableHeader"), cell("tableHeader")), row(cell("tableCell"))] }))).toContain("TABLE_SHAPE");
    expect(codes(wrap({ type: "table", content: [row(cell("tableHeader", "left")), row(cell("tableCell", "right"))] }))).toContain("TABLE_ALIGN");
  });

  it("checks marks: unknown, duplicate, code exclusivity, link href and attributes", () => {
    const text = (marks: unknown): Document => wrap({ type: "paragraph", content: [{ type: "text", text: "a", marks } as Node] });
    expect(codes(text([{ type: "sup" }]))).toContain("MARK_UNKNOWN");
    expect(codes(text([{ type: "bold" }, { type: "bold" }]))).toContain("MARK_DUPLICATE");
    expect(codes(text([{ type: "code" }, { type: "bold" }]))).toContain("MARK_CONFLICT");
    expect(codes(text([{ type: "bold", attrs: { x: 1 } }]))).toContain("ATTR_UNKNOWN");
    expect(codes(text([{ type: "link" }]))).toContain("ATTR_MISSING");
    expect(codes(text([{ type: "link", attrs: { href: "javascript:alert(1)" } }]))).toContain("HREF_NOT_ALLOWED");
    expect(codes(text([{ type: "link", attrs: { href: "data:text/html,x" } }]))).toContain("HREF_NOT_ALLOWED");
    expect(codes(text([{ type: "link", attrs: { href: "/relative" } }]))).toContain("HREF_NOT_ALLOWED");
    expect(codes(text([{ type: "link", attrs: { href: "https://a.co", rel: "x" } }]))).toContain("ATTR_UNKNOWN");
    expect(codes(text([{ type: "link", attrs: { href: "https://a.co", title: 3 } }]))).toContain("ATTR_INVALID");
    for (const href of ["https://a.co/x", "http://a.co", "mailto:a@b.co", "#top"]) {
      expect(codes(text([{ type: "link", attrs: { href, title: null } }]))).toEqual([]);
    }
  });

  it("reports JSON Pointer paths", () => {
    const v = validateDocument(wrap(P("ok"), { type: "heading", attrs: { level: 9 } }));
    expect(v).toEqual([{ path: "/doc/content/1/attrs/level", code: "ATTR_INVALID", message: expect.any(String) }]);
  });

  it("returns violations as details of the A04_DOCUMENT_INVALID error", () => {
    const e = expectError(() => convert({ source: "JSON", target: "JSON", document: wrap({ type: "iframe" }) }), "A04_DOCUMENT_INVALID");
    expect(e.details?.violations).toContainEqual({ path: "/doc/content/0/type", code: "NODE_UNKNOWN", message: expect.any(String) });
  });
});

describe("A04-R04 limits (A04_INPUT_TOO_LARGE)", () => {
  const nested = (levels: number): Document => {
    let node: Node = { type: "paragraph" };
    for (let i = 0; i < levels; i++) node = { type: "blockquote", content: [node] };
    return wrap(node);
  };

  it("allows depth 32 (doc = 1) and rejects 33", () => {
    expect(validateDocument(nested(30))).toEqual([]);
    const e = expectError(() => validateDocument(nested(31)), "A04_INPUT_TOO_LARGE");
    expect(e.details).toMatchObject({ limit: 32, actual: 33 });
    expectError(() => convert({ source: "JSON", target: "HTML", document: nested(31) }), "A04_INPUT_TOO_LARGE");
  });

  it("does not recurse on absurdly deep input", () => {
    expectError(() => validateDocument(nested(5000)), "A04_INPUT_TOO_LARGE");
  });

  it("allows 20000 nodes and rejects 20001", () => {
    const paragraphs = (n: number): Document => wrap(...Array.from({ length: n }, (): Node => ({ type: "paragraph" })));
    expect(validateDocument(paragraphs(19999))).toEqual([]);
    const e = expectError(() => validateDocument(paragraphs(20000)), "A04_INPUT_TOO_LARGE");
    expect(e.details).toMatchObject({ limit: 20000, actual: 20001 });
  });

  it("rejects a Document whose canonical JSON is over 2 MiB", () => {
    const big = wrap({ type: "paragraph", content: [{ type: "text", text: "a".repeat(2 * 1024 * 1024) }] });
    const e = expectError(() => validateDocument(big), "A04_INPUT_TOO_LARGE");
    expect(e.details).toMatchObject({ limit: 2 * 1024 * 1024 });
  });

  it("measures the 2 MiB limit in UTF-8 bytes", () => {
    const text = "가".repeat(Math.ceil((2 * 1024 * 1024) / 3));
    expectError(() => validateDocument(wrap({ type: "paragraph", content: [{ type: "text", text }] })), "A04_INPUT_TOO_LARGE");
  });

  it("rejects Markdown over 1 MiB (bytes) and accepts exactly 1 MiB", () => {
    const e = expectError(() => convert({ source: "MARKDOWN", target: "JSON", markdown: "a".repeat(1024 * 1024 + 1) }), "A04_INPUT_TOO_LARGE");
    expect(e.details).toMatchObject({ limit: 1024 * 1024, actual: 1024 * 1024 + 1 });
    expectError(() => convert({ source: "MARKDOWN", target: "JSON", markdown: "가".repeat(400000) }), "A04_INPUT_TOO_LARGE");
    const ok = convert({ source: "MARKDOWN", target: "JSON", markdown: `${"a".repeat(1024 * 1024 - 1)}\n` });
    expect(ok.blocked).toBe(false);
  });

  it("rejects Markdown that parses into a document deeper than 32", () => {
    const md = `${"> ".repeat(40)}deep`;
    expectError(() => convert({ source: "MARKDOWN", target: "JSON", markdown: md }), "A04_INPUT_TOO_LARGE");
  });
});
