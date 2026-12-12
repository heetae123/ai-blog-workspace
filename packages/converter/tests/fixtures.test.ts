import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { convert } from "../src/index.js";
import type { ConversionRequest, ConversionResult, Document, Node } from "../src/index.js";
import { FIXTURES, fixtureNames, readText, runCli, schemaErrors } from "./helpers.js";

const NODE_TYPES = [
  "doc", "paragraph", "text", "heading", "bulletList", "orderedList", "listItem", "taskList", "taskItem",
  "blockquote", "callout", "codeBlock", "horizontalRule", "hardBreak", "image", "attachment", "table",
  "tableRow", "tableHeader", "tableCell", "mathInline", "mathBlock", "mermaid", "unsupportedBlock",
];
const MARK_TYPES = ["bold", "italic", "strike", "code", "link", "underline"];

function load(name: string): { request: ConversionRequest; doc: Document; md: string; html: string; warnings: unknown; mdWarnings: unknown; fromMarkdown: boolean } {
  const dir = join(FIXTURES, name);
  const fromMarkdown = existsSync(join(dir, "input.md"));
  const request: ConversionRequest = fromMarkdown
    ? { source: "MARKDOWN", target: "JSON", markdown: readText(dir, "input.md") }
    : { source: "JSON", target: "JSON", document: JSON.parse(readText(dir, "input.json")) as Document };
  return {
    request,
    fromMarkdown,
    doc: JSON.parse(readText(dir, "document.json")) as Document,
    md: readText(dir, "output.md"),
    html: readText(dir, "output.html").replace(/\n$/, ""),
    warnings: JSON.parse(readText(dir, "warnings.json")),
    mdWarnings: JSON.parse(readText(dir, "warnings.md.json")),
  };
}

const names = fixtureNames();

describe("A04-R02 golden fixtures", () => {
  it("has fixtures", () => {
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  for (const name of names) {
    describe(name, () => {
      const f = load(name);

      it("source -> JSON equals the golden Document and warnings; Document matches Document.json", () => {
        const r = convert(f.request);
        expect(r.document).toEqual(f.doc);
        expect(r.warnings).toEqual(f.warnings);
        expect(schemaErrors("Document.json", r.document)).toBeNull();
        expect(schemaErrors("ConversionResult.json", r)).toBeNull();
      });

      it("source -> Markdown equals the golden canonical Markdown", () => {
        const r = convert({ ...f.request, target: "MARKDOWN" });
        expect(r.content).toBe(f.md);
        expect(r.warnings).toEqual(f.mdWarnings);
        expect(schemaErrors("ConversionResult.json", r)).toBeNull();
      });

      it("source -> HTML equals the golden HTML", () => {
        const r = convert({ ...f.request, target: "HTML" });
        expect(r.content).toBe(f.html);
        expect(schemaErrors("ConversionResult.json", r)).toBeNull();
      });

      it("is idempotent: the golden Markdown parses back to the golden Document", () => {
        if (f.mdWarnings && (f.mdWarnings as { severity: string }[]).some((w) => w.severity === "WARNING")) return;
        const back = convert({ source: "MARKDOWN", target: "JSON", markdown: f.md });
        expect(back.document).toEqual(f.doc);
      });

      it("canonical Markdown is a fixed point of Markdown -> Markdown", () => {
        const again = convert({ source: "MARKDOWN", target: "MARKDOWN", markdown: f.md });
        if ((f.mdWarnings as { severity: string }[]).every((w) => w.severity === "INFO")) expect(again.content).toBe(f.md);
      });
    });
  }

  it("covers every node type and mark type of the catalog", () => {
    const nodes = new Set<string>();
    const marks = new Set<string>();
    const walk = (n: Node): void => {
      nodes.add(n.type);
      for (const m of n.marks ?? []) marks.add(m.type);
      for (const c of n.content ?? []) walk(c);
    };
    for (const name of names) walk(load(name).doc.doc);
    expect([...nodes].sort()).toEqual([...NODE_TYPES].sort());
    expect([...marks].sort()).toEqual([...MARK_TYPES].sort());
  });
});

describe("A04-R06 browser build and server CLI agree on every fixture", () => {
  for (const name of names) {
    it(name, async () => {
      const f = load(name);
      const bundle = (await import(join(FIXTURES, "..", "dist", "index.js"))) as { convert: (r: ConversionRequest) => ConversionResult; CONVERTER_VERSION: string };
      for (const target of ["JSON", "MARKDOWN", "HTML"] as const) {
        const request = { ...f.request, target };
        const inProcess = convert(request);
        expect(bundle.convert(request)).toEqual(inProcess);
        const cli = runCli({ protocol: 1, op: "convert", request });
        expect(cli.status).toBe(0);
        const body = JSON.parse(cli.stdout) as { ok: boolean; result: ConversionResult };
        expect(body.ok).toBe(true);
        expect(body.result).toEqual(inProcess);
        expect(body.result.converter_version).toBe(bundle.CONVERTER_VERSION);
      }
    });
  }
});
