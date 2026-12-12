import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONVERTER_VERSION, ConverterError, convert } from "../src/index.js";
import type { ConversionRequest, Document } from "../src/index.js";
import { ROOT, schemaErrors } from "./helpers.js";

const doc = (text: string): Document => ({
  schema_version: 1,
  doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  asset_ids: [],
});

function fields(req: unknown): Record<string, string[]> {
  try {
    convert(req as ConversionRequest);
  } catch (e) {
    expect(e).toBeInstanceOf(ConverterError);
    expect((e as ConverterError).code).toBe("VALIDATION_FAILED");
    return (e as ConverterError).details?.fields as Record<string, string[]>;
  }
  throw new Error("expected VALIDATION_FAILED");
}

describe("converter_version", () => {
  it("is <package semver>+schema.<schema_version>", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
    expect(CONVERTER_VERSION).toBe(`${pkg.version}+schema.1`);
    expect(CONVERTER_VERSION).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+\+schema\.[0-9]+$/);
  });
});

describe("request validation (VALIDATION_FAILED)", () => {
  it("rejects non-objects, unknown fields and bad enums", () => {
    expect(fields(null)).toHaveProperty("non_field_errors");
    expect(fields([])).toHaveProperty("non_field_errors");
    expect(fields({ source: "XML", target: "PDF" })).toMatchObject({ source: expect.any(Array), target: expect.any(Array) });
    expect(fields({ source: "JSON", target: "JSON", document: doc("a"), extra: 1 })).toHaveProperty("extra");
  });

  it("requires document for JSON sources and markdown for MARKDOWN sources, never both", () => {
    expect(fields({ source: "JSON", target: "JSON" })).toHaveProperty("document");
    expect(fields({ source: "JSON", target: "JSON", document: doc("a"), markdown: "x" })).toHaveProperty("markdown");
    expect(fields({ source: "MARKDOWN", target: "JSON" })).toHaveProperty("markdown");
    expect(fields({ source: "MARKDOWN", target: "JSON", markdown: "x", document: doc("a") })).toHaveProperty("document");
    expect(fields({ source: "MARKDOWN", target: "JSON", markdown: 5 })).toHaveProperty("markdown");
    expect(fields({ source: "JSON", target: "JSON", document: "x" })).toHaveProperty("document");
  });

  it("GITHUB_REPOSITORY_VIEW needs target MARKDOWN; asset_paths only with it", () => {
    expect(fields({ source: "JSON", target: "HTML", profile: "GITHUB_REPOSITORY_VIEW", document: doc("a") })).toHaveProperty("profile");
    expect(fields({ source: "JSON", target: "JSON", profile: "GITHUB_REPOSITORY_VIEW", document: doc("a") })).toHaveProperty("profile");
    expect(fields({ source: "JSON", target: "MARKDOWN", asset_paths: {}, document: doc("a") })).toHaveProperty("asset_paths");
    expect(fields({ source: "JSON", target: "MARKDOWN", profile: "DEFAULT", asset_paths: {}, document: doc("a") })).toHaveProperty("asset_paths");
    expect(fields({ source: "JSON", target: "MARKDOWN", profile: "NOPE", document: doc("a") })).toHaveProperty("profile");
    expect(fields({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { nope: "a.png" }, document: doc("a") })).toHaveProperty("asset_paths");
  });
});

describe("conversion matrix and result shape (ConversionResult.json)", () => {
  const sources: ConversionRequest[] = [
    { source: "JSON", target: "JSON", document: doc("한글 *text*") },
    { source: "MARKDOWN", target: "JSON", markdown: "한글 *text*" },
  ];
  for (const base of sources) {
    for (const target of ["JSON", "MARKDOWN", "HTML"] as const) {
      it(`${base.source} -> ${target}`, () => {
        const r = convert({ ...base, target });
        expect(schemaErrors("ConversionResult.json", r)).toBeNull();
        expect(r.target).toBe(target);
        expect(r.profile).toBe("DEFAULT");
        expect(r.blocked).toBe(false);
        expect(r.converter_version).toBe(CONVERTER_VERSION);
        if (target === "JSON") expect(r.document).toBeDefined();
        else expect(typeof r.content).toBe("string");
      });
    }
  }

  it("echoes the requested profile", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: {}, document: doc("a") });
    expect(r.profile).toBe("GITHUB_REPOSITORY_VIEW");
    expect(schemaErrors("ConversionResult.json", r)).toBeNull();
  });

  it("JSON -> JSON returns the normalized Document (defaults filled, asset_ids recomputed)", () => {
    const messy: Document = {
      schema_version: 1,
      doc: { type: "doc", content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }, { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] }] },
      asset_ids: [],
    };
    const r = convert({ source: "JSON", target: "JSON", document: messy });
    expect(r.document?.doc.content?.[0]?.content).toEqual([{ type: "text", text: "ab" }]);
    expect(r.document?.doc.content?.[1]?.attrs).toEqual({ start: 1 });
  });

  it("Markdown -> Markdown canonicalizes", () => {
    const r = convert({ source: "MARKDOWN", target: "MARKDOWN", markdown: "Title\n=====\n\n* a\n* b\n" });
    expect(r.content).toBe("# Title\n\n- a\n- b\n");
  });

  it("empty Markdown gives one empty paragraph and empty output", () => {
    const j = convert({ source: "MARKDOWN", target: "JSON", markdown: "" });
    expect(j.document?.doc.content).toEqual([{ type: "paragraph" }]);
    expect(convert({ source: "MARKDOWN", target: "MARKDOWN", markdown: "\n\n" }).content).toBe("");
  });
});

describe("malformed Markdown input", () => {
  const inputs = ["\u0000\u0001", "[unclosed(", "![", "```\nnever closed", "$$\nnever closed", "| a |\n| --- |\n| b | c | d |", "> > > >", "<div", "&#xZZ;", "\ud800 lone surrogate", "* * *\n- - -\n___", "1. \n2. \n", "[]()", "<<<>>>", "\\", "# \n#\n##", "- \n-\n", "```mermaid\n```", "$$$$", "[^]: x", "---\n---\n"];
  for (const markdown of inputs) {
    it(JSON.stringify(markdown), () => {
      const r = convert({ source: "MARKDOWN", target: "MARKDOWN", markdown });
      expect(schemaErrors("ConversionResult.json", r)).toBeNull();
      // Whatever comes out is itself a valid, stable document.
      const again = convert({ source: "MARKDOWN", target: "JSON", markdown: r.content as string });
      expect(again.blocked).toBe(false);
    });
  }
});
