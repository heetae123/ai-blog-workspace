import { describe, expect, it } from "vitest";
import { convert } from "../src/index.js";
import type { Document, Node } from "../src/index.js";
import { schemaErrors } from "./helpers.js";

const A = "0b1c2d3e-0000-4000-8000-00000000000a";
const B = "0b1c2d3e-0000-4000-8000-00000000000b";
const doc: Document = {
  schema_version: 1,
  doc: {
    type: "doc",
    content: [
      { type: "image", attrs: { asset_id: A, src: null, alt: "그림", title: "제목" } },
      { type: "attachment", attrs: { asset_id: B, name: "보고서.pdf" } },
      { type: "image", attrs: { asset_id: null, src: "https://example.com/e.png", alt: "", title: null } },
      { type: "mathBlock", attrs: { latex: "x^2" } },
      { type: "mermaid", attrs: { code: "graph TD" } },
      { type: "callout", attrs: { kind: "NOTE" }, content: [{ type: "paragraph", content: [{ type: "text", text: "참고" }] }] },
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "완료" }] }] }] },
    ] as Node[],
  },
  asset_ids: [A, B],
};

describe("A04-R05 (generation side) GITHUB_REPOSITORY_VIEW profile", () => {
  it("rewrites asset:// to the repository-relative asset_paths and keeps the other constructs", () => {
    const r = convert({
      source: "JSON",
      target: "MARKDOWN",
      profile: "GITHUB_REPOSITORY_VIEW",
      asset_paths: { [A]: "posts/hello/assets/a.png", [B]: "posts/hello/assets/한글 보고서.pdf".replace(" ", "-") },
      document: doc,
    });
    expect(r.blocked).toBe(false);
    expect(r.content).toBe(
      [
        '![그림](posts/hello/assets/a.png "제목")',
        '[보고서.pdf](posts/hello/assets/한글-보고서.pdf "attachment")',
        "![](https://example.com/e.png)",
        "$$\nx^2\n$$",
        "```mermaid\ngraph TD\n```",
        "> [!NOTE]\n> 참고",
        "- [x] 완료",
      ].join("\n\n") + "\n",
    );
    expect(r.content).not.toContain("asset://");
    expect(schemaErrors("ConversionResult.json", r)).toBeNull();
  });

  it("accepts upper-case asset ids in asset_paths", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { [A.toUpperCase()]: "a.png", [B]: "b.pdf" }, document: doc });
    expect(r.blocked).toBe(false);
  });

  it("blocks when any referenced asset has no path, with one BLOCKING warning per reference", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { [A]: "a.png" }, document: doc });
    expect(r.blocked).toBe(true);
    expect(r.warnings).toEqual([{ severity: "BLOCKING", code: "A04_ASSET_PATH_MISSING", path: "/doc/content/1", message: expect.any(String) }]);
    expect(r).not.toHaveProperty("content");
    const none = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", document: doc });
    expect(none.warnings.filter((w) => w.code === "A04_ASSET_PATH_MISSING")).toHaveLength(2);
  });

  it("works from Markdown source too (asset:// rewritten; paths are whole-document)", () => {
    const r = convert({ source: "MARKDOWN", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { [A]: "x/a.png" }, markdown: `![alt](asset://${A})\n\n<div>raw</div>\n` });
    expect(r.content).toBe("![alt](x/a.png)\n\n```html\n<div>raw</div>\n```\n");
    const missing = convert({ source: "MARKDOWN", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", markdown: `![alt](asset://${A})\n` });
    expect(missing.blocked).toBe(true);
    expect(missing.warnings.map((w) => w.path)).toContain("");
  });

  it("DEFAULT profile keeps asset:// references", () => {
    expect(convert({ source: "JSON", target: "MARKDOWN", document: doc }).content).toContain(`asset://${A}`);
  });
});
