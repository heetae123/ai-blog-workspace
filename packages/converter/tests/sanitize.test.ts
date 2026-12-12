import { describe, expect, it } from "vitest";
import { ConverterError, convert } from "../src/index.js";
import type { Document, Node } from "../src/index.js";
import { genDocument } from "./gen.js";

const ALLOWED_TAGS = new Set("p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code hr br img table thead tbody tr th td strong em s u a span div input".split(" "));
const ALLOWED_ATTRS: Record<string, RegExp> = {
  a: /^(href|title|rel|target|class)$/,
  img: /^(src|alt|title|data-asset-id)$/,
  ol: /^start$/,
  li: /^(class|data-checked)$/,
  input: /^(type|disabled|checked)$/,
  code: /^class$/,
  span: /^(class|data-latex)$/,
  div: /^(class|data-latex)$/,
  pre: /^class$/,
  ul: /^class$/,
  th: /^class$/,
  td: /^class$/,
};

/** Strict mini tokenizer: every tag must be allow-listed and every attribute double-quoted and allow-listed. */
function auditHtml(html: string): string[] {
  const problems: string[] = [];
  const tag = /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*>/g;
  let rest = html.replace(tag, (_all, close: string, name: string, attrs: string) => {
    if (!ALLOWED_TAGS.has(name)) problems.push(`tag <${name}>`);
    if (close && attrs.trim()) problems.push(`attrs on closing tag </${name}>`);
    for (const m of attrs.matchAll(/\s+([a-z-]+)(?:="([^"]*)")?/g)) {
      const attr = m[1] as string;
      const value = m[2] ?? "";
      if (!(ALLOWED_ATTRS[name]?.test(attr) ?? false)) problems.push(`attr ${attr} on <${name}>`);
      if (/^on/i.test(attr) || attr === "style" || attr === "id" || attr === "srcset") problems.push(`forbidden attr ${attr}`);
      if ((attr === "href" || attr === "src") && !/^(https?:\/\/|mailto:|#|\/api\/v1\/assets\/[0-9a-f-]{36}\/download$)/i.test(value.replace(/&amp;/g, "&"))) problems.push(`url ${value}`);
      if (attr === "class" && !/^(language-[A-Za-z0-9_+#.-]+|(aibw-[a-z-]+)( aibw-[a-z-]+)*|aibw-[a-z-]+)$/.test(value)) problems.push(`class ${value}`);
      if (attr === "type" && value !== "checkbox") problems.push(`input type ${value}`);
    }
    return "";
  });
  // After removing well-formed allow-listed tags nothing may look like markup anymore.
  rest = rest.replace(/&(?:amp|lt|gt|quot|#39);/g, "");
  if (/[<>]/.test(rest)) problems.push(`stray angle bracket: ${rest.slice(0, 80)}`);
  return problems;
}

const html = (markdown: string): string => convert({ source: "MARKDOWN", target: "HTML", markdown }).content as string;

describe("A04-R04 XSS: Markdown input", () => {
  const attacks: [string, string][] = [
    ["javascript: link", "[x](javascript:alert(1))"],
    ["mixed-case javascript: link", "[x](JaVaScRiPt:alert(1))"],
    ["entity-encoded javascript: link", "[x](&#106;avascript:alert(1))"],
    ["tab-split javascript: link", "[x](java\tscript:alert(1))"],
    ["leading-space javascript: link", "[x]( javascript:alert(1))"],
    ["data: link", "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)"],
    ["vbscript: link", "[x](vbscript:msgbox(1))"],
    ["file: link", "[x](file:///etc/passwd)"],
    ["protocol-relative link", "[x](//evil.example/x)"],
    ["javascript: autolink", "<javascript:alert(1)>"],
    ["reference-style javascript: link", "[x][r]\n\n[r]: javascript:alert(1)"],
    ["script block", "<script>alert(1)</script>"],
    ["script inline", "hello <script>alert(1)</script> world"],
    ["img onerror inline", "<img src=x onerror=alert(1)>"],
    ["img onerror block", "<img src=x onerror=alert(1)>\n\ntext"],
    ["event handler on div", '<div onclick="alert(1)">x</div>'],
    ["svg onload", "<svg onload=alert(1)></svg>"],
    ["iframe", '<iframe src="https://evil.example"></iframe>'],
    ["style tag", "<style>body{display:none}</style>"],
    ["html comment with script", "<!-- <script>alert(1)</script> -->"],
    ["data: image", "![x](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)"],
    ["javascript: image", "![x](javascript:alert(1))"],
    ["onerror via alt", '![" onerror="alert(1)](https://example.com/a.png)'],
    ["quote-breaking link title", '[x](https://example.com "\\" onmouseover=\\"alert(1)")'],
    ["quote-breaking href", '[x](https://example.com/"onmouseover="alert(1))'],
    ["angle brackets in code", "```html\n<script>alert(1)</script>\n```"],
    ["angle brackets in inline code", "`<img src=x onerror=alert(1)>`"],
    ["latex with markup", "$<img src=x onerror=alert(1)>$ and\n\n$$\n<script>alert(1)</script>\n$$"],
    ["mermaid with markup", '```mermaid\ngraph TD\n  A["<img src=x onerror=alert(1)>"]\n```'],
    ["code language injection", '```js" onclick="alert(1)\ncode\n```'],
    ["table cell injection", "| a |\n| --- |\n| <script>alert(1)</script> |"],
    ["task item", "- [x] <script>alert(1)</script>"],
    ["image title injection", '![a](https://example.com/a.png "x\\" onerror=\\"alert(1)")'],
    ["asset-looking image with traversal", "![a](asset://../../etc/passwd)"],
    ["null bytes", "[x](java\u0000script:alert(1))"],
  ];
  for (const [name, markdown] of attacks) {
    it(name, () => {
      const out = html(markdown);
      expect(auditHtml(out)).toEqual([]);
      expect(out.toLowerCase()).not.toContain("<script");
      const tagsOnly = (out.match(/<[^>]*>/g) ?? []).join("").replace(/="[^"]*"/g, "");
      expect(tagsOnly.toLowerCase()).not.toMatch(/\son[a-z]+/);
      expect(out.toLowerCase()).not.toMatch(/(href|src)="\s*(javascript|data|vbscript|file):/);
    });
  }

  it("keeps dangerous source text only as escaped text", () => {
    expect(html("<script>alert(1)</script>")).toBe('<pre class="aibw-unsupported">&lt;script&gt;alert(1)&lt;/script&gt;</pre>');
    expect(html("a <img src=x onerror=alert(1)> b")).toBe("<p>a &lt;img src=x onerror=alert(1)&gt; b</p>");
  });

  it("reports removed links and images as warnings instead of failing", () => {
    const r = convert({ source: "MARKDOWN", target: "HTML", markdown: "[x](javascript:alert(1)) ![y](data:image/png;base64,AA)" });
    expect(r.warnings.map((w) => w.code)).toEqual(["A04_LINK_REMOVED", "A04_IMAGE_SRC_REMOVED"]);
    expect(r.content).toBe("<p>x y</p>");
  });

  it("adds rel and target to every link and never emits an unquoted attribute", () => {
    const out = html("[a](https://example.com) and <https://example.org>");
    expect(out.match(/<a /g)).toHaveLength(2);
    for (const a of out.match(/<a [^>]*>/g) ?? []) {
      expect(a).toContain('rel="noopener noreferrer nofollow"');
      expect(a).toContain('target="_blank"');
    }
  });
});

describe("A04-R04 XSS: Document input is validated, never passed through", () => {
  const wrap = (...content: Node[]): Document => ({ schema_version: 1, doc: { type: "doc", content }, asset_ids: [] });
  const text = (t: string, marks?: unknown): Node => ({ type: "text", text: t, ...(marks ? { marks } : {}) }) as Node;
  const reject = (doc: Document): void => {
    try {
      convert({ source: "JSON", target: "HTML", document: doc });
    } catch (e) {
      expect(e).toBeInstanceOf(ConverterError);
      expect((e as ConverterError).code).toBe("A04_DOCUMENT_INVALID");
      return;
    }
    throw new Error("expected rejection");
  };

  it("rejects javascript:/data:/vbscript: hrefs and image sources", () => {
    for (const href of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example", "/local/path", "https://a.co/x y", "https://a.co/\u0000"]) {
      reject(wrap({ type: "paragraph", content: [text("x", [{ type: "link", attrs: { href } }])] }));
    }
    for (const src of ["data:image/png;base64,AA", "javascript:alert(1)", "/api/v1/assets/x", "ftp://a.co/a.png", "https://a.co/a.png\" onerror=\"x"]) {
      reject(wrap({ type: "image", attrs: { src } }));
    }
  });

  it("rejects raw HTML smuggled in as node types, attributes or keys", () => {
    reject(wrap({ type: "html", content: [] } as unknown as Node));
    reject(wrap({ type: "paragraph", attrs: { onclick: "alert(1)" } }));
    reject(wrap({ type: "paragraph", attrs: { style: "x" }, content: [] }));
    reject(wrap({ type: "paragraph", content: [text("x", [{ type: "link", attrs: { href: "https://a.co", onclick: "x" } }])] }));
    reject(wrap({ type: "codeBlock", attrs: { language: 'js" onclick="x' } }));
    reject(wrap({ type: "unsupportedBlock", attrs: { format: "svg", raw: "<svg>", reason: "A04_X" } }));
  });

  it("escapes markup inside every text-carrying attribute and node", () => {
    const evil = `<script>alert("x")</script>&'`;
    const doc = wrap(
      { type: "paragraph", content: [text(evil), { type: "mathInline", attrs: { latex: evil } }, text(evil, [{ type: "link", attrs: { href: "https://a.co/?a=1&b=2", title: evil } }])] },
      { type: "heading", attrs: { level: 1 }, content: [text(evil)] },
      { type: "codeBlock", attrs: { language: "js" }, content: [{ type: "text", text: evil }] },
      { type: "mathBlock", attrs: { latex: evil } },
      { type: "mermaid", attrs: { code: evil } },
      { type: "unsupportedBlock", attrs: { format: "html", raw: evil, reason: "A04_RAW_HTML_PRESERVED" } },
      { type: "image", attrs: { src: "https://a.co/a.png", alt: evil, title: evil } },
      { type: "attachment", attrs: { asset_id: "0b1c2d3e-0000-4000-8000-000000000001", name: evil } },
    );
    doc.asset_ids = ["0b1c2d3e-0000-4000-8000-000000000001"];
    const out = convert({ source: "JSON", target: "HTML", document: doc }).content as string;
    expect(auditHtml(out)).toEqual([]);
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("href=\"https://a.co/?a=1&amp;b=2\"");
  });
});

describe("A04-R04 path traversal and unsafe asset paths", () => {
  const ID = "0b1c2d3e-0000-4000-8000-000000000001";
  const doc: Document = {
    schema_version: 1,
    doc: { type: "doc", content: [{ type: "image", attrs: { asset_id: ID, src: null, alt: "", title: null } }] },
    asset_ids: [ID],
  };
  const bad = ["../secret.png", "a/../../b.png", "/etc/passwd", "a\\b.png", "a b.png", "./", "..", "a/./b", ""];
  for (const path of bad) {
    it(`rejects asset path ${JSON.stringify(path)}`, () => {
      try {
        convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { [ID]: path }, document: doc });
      } catch (e) {
        expect((e as ConverterError).code).toBe("VALIDATION_FAILED");
        return;
      }
      throw new Error("expected VALIDATION_FAILED");
    });
  }
  it("accepts a normal repository-relative path and percent-encodes markup characters", () => {
    const r = convert({ source: "JSON", target: "MARKDOWN", profile: "GITHUB_REPOSITORY_VIEW", asset_paths: { [ID]: "assets/한글#1?.png" }, document: doc });
    expect(r.content).toBe("![](assets/한글%231%3F.png)\n");
  });
  it("never lets an asset id become a path (asset:// stays opaque in DEFAULT)", () => {
    expect(convert({ source: "JSON", target: "MARKDOWN", document: doc }).content).toBe(`![](asset://${ID})\n`);
  });
});

describe("A04-R04 every generated HTML is allow-listed (property)", () => {
  for (let seed = 1; seed <= 300; seed++) {
    it(`seed ${seed}`, () => {
      const out = convert({ source: "JSON", target: "HTML", document: genDocument(seed) }).content as string;
      expect(auditHtml(out)).toEqual([]);
    });
  }
});
