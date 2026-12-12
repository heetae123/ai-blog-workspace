import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalize, convert, sha256Hex } from "../src/index.js";
import type { Document } from "../src/index.js";
import { genDocument } from "./gen.js";

const A = "0b1c2d3e-0000-4000-8000-00000000000a";

describe("A04-R07 single .md import", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchSpy = vi.fn(() => {
      throw new Error("network access is forbidden");
    });
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps external images as links, warns, and never touches the network", () => {
    const md = "# 가져오기\n\n![외부](https://example.com/a.png)\n\n![또](http://example.org/b.jpg \"제목\")\n";
    const r = convert({ source: "MARKDOWN", target: "JSON", markdown: md });
    expect(r.warnings.filter((w) => w.code === "A04_EXTERNAL_IMAGE_LINKED").map((w) => w.path)).toEqual(["L3", "L5"]);
    const images = (r.document as Document).doc.content?.filter((n) => n.type === "image");
    expect(images?.map((n) => n.attrs)).toEqual([
      { asset_id: null, src: "https://example.com/a.png", alt: "외부", title: null },
      { asset_id: null, src: "http://example.org/b.jpg", alt: "또", title: "제목" },
    ]);
    expect((r.document as Document).asset_ids).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports unsupported constructs and still returns the preserved original text", () => {
    const md = "---\ntitle: x\n---\n\n<div>raw</div>\n\n본문[^1]\n\n[^1]: 각주\n";
    const r = convert({ source: "MARKDOWN", target: "JSON", markdown: md });
    expect(r.warnings.map((w) => w.code)).toEqual(["A04_FRONT_MATTER_PRESERVED", "A04_RAW_HTML_PRESERVED", "A04_FOOTNOTE_UNSUPPORTED", "A04_FOOTNOTE_UNSUPPORTED"]);
    const blocks = (r.document as Document).doc.content ?? [];
    expect(blocks[0]).toEqual({ type: "unsupportedBlock", attrs: { format: "markdown", raw: "---\ntitle: x\n---", reason: "A04_FRONT_MATTER_PRESERVED" } });
    expect(blocks[1]).toEqual({ type: "unsupportedBlock", attrs: { format: "html", raw: "<div>raw</div>", reason: "A04_RAW_HTML_PRESERVED" } });
  });

  it("source_hash identifies the imported text, so the approval can be bound to it", () => {
    const md = "a\r\nb\r\n";
    const r = convert({ source: "MARKDOWN", target: "JSON", markdown: md });
    expect(r.source_hash).toBe(sha256Hex("a\nb\n"));
  });

  it("the input string is never modified (it is immutable) and conversion is repeatable", () => {
    const md = "* a\n* b\n";
    const first = convert({ source: "MARKDOWN", target: "JSON", markdown: md });
    const second = convert({ source: "MARKDOWN", target: "JSON", markdown: md });
    expect(second).toEqual(first);
    expect(md).toBe("* a\n* b\n");
  });
});

describe("A04-R07 export and round trip", () => {
  it("exports a Document to Markdown that imports back to the same Document", () => {
    const doc: Document = {
      schema_version: 1,
      doc: {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "내보내기" }] },
          { type: "paragraph", content: [{ type: "text", text: "굵게", marks: [{ type: "bold" }] }, { type: "text", text: " 와 " }, { type: "mathInline", attrs: { latex: "x^2" } }] },
          { type: "image", attrs: { asset_id: A, src: null, alt: "그림", title: null } },
        ],
      },
      asset_ids: [A],
    };
    const exported = convert({ source: "JSON", target: "MARKDOWN", document: doc });
    expect(exported.warnings).toEqual([]);
    expect(exported.content).toBe(`# 내보내기\n\n**굵게** 와 $x^2$\n\n![그림](asset://${A})\n`);
    const imported = convert({ source: "MARKDOWN", target: "JSON", markdown: exported.content as string });
    expect(canonicalize(imported.document)).toBe(canonicalize(convert({ source: "JSON", target: "JSON", document: doc }).document));
  });

  it("round trips 200 random documents with no WARNING-level loss", () => {
    for (let seed = 5000; seed < 5200; seed++) {
      const doc = genDocument(seed);
      const out = convert({ source: "JSON", target: "MARKDOWN", document: doc });
      expect(out.warnings.filter((w) => w.severity !== "INFO"), `seed ${seed}`).toEqual([]);
      const back = convert({ source: "MARKDOWN", target: "JSON", markdown: out.content as string });
      expect(back.warnings.filter((w) => w.severity !== "INFO" && w.code !== "A04_EXTERNAL_IMAGE_LINKED" && w.code !== "A04_FOOTNOTE_UNSUPPORTED"), `seed ${seed}`).toEqual([]);
    }
  });

  it("export is a fixed point: Markdown -> Document -> Markdown -> Document is stable", () => {
    for (let seed = 6000; seed < 6050; seed++) {
      const md1 = convert({ source: "JSON", target: "MARKDOWN", document: genDocument(seed) }).content as string;
      const doc2 = convert({ source: "MARKDOWN", target: "JSON", markdown: md1 }).document as Document;
      const md2 = convert({ source: "JSON", target: "MARKDOWN", document: doc2 }).content as string;
      expect(md2).toBe(md1);
    }
  });
});
