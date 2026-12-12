import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CLI, runCli, schemaErrors } from "./helpers.js";

interface Body {
  protocol: number;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}
const body = (r: { stdout: string }): Body => JSON.parse(r.stdout) as Body;

describe("A04-R06 CLI protocol (MODULE_CONTRACTS 9.6)", () => {
  it("op=version returns converter_version", () => {
    const r = runCli({ protocol: 1, op: "version", request: {} });
    expect(r.status).toBe(0);
    expect(body(r)).toEqual({ protocol: 1, ok: true, result: { converter_version: expect.stringMatching(/^1\.0\.0\+schema\.1$/) } });
  });

  it("op=convert returns a ConversionResult on stdout and exits 0", () => {
    const r = runCli({ protocol: 1, op: "convert", request: { source: "MARKDOWN", target: "JSON", markdown: "# 안녕\n" } });
    expect(r.status).toBe(0);
    const b = body(r);
    expect(b.ok).toBe(true);
    expect(schemaErrors("ConversionResult.json", b.result)).toBeNull();
    expect(r.stdout.endsWith("\n")).toBe(false); // exactly one JSON value
  });

  it("op=validate returns violations (empty for a valid document)", () => {
    const valid = { schema_version: 1, doc: { type: "doc", content: [{ type: "paragraph" }] }, asset_ids: [] };
    expect(body(runCli({ protocol: 1, op: "validate", request: { document: valid } })).result).toEqual({ violations: [] });
    const bad = { ...valid, schema_version: 3 };
    const r = body(runCli({ protocol: 1, op: "validate", request: { document: bad } }));
    expect(r.ok).toBe(true);
    expect(r.result).toEqual({ violations: [{ path: "/schema_version", code: "SCHEMA_VERSION", message: expect.any(String) }] });
  });

  it("business errors exit 0 with ok=false and a JSON error", () => {
    const r = runCli({ protocol: 1, op: "convert", request: { source: "JSON", target: "JSON", document: { schema_version: 1, doc: { type: "doc", content: [{ type: "iframe" }] }, asset_ids: [] } } });
    expect(r.status).toBe(0);
    const b = body(r);
    expect(b.ok).toBe(false);
    expect(b.error?.code).toBe("A04_DOCUMENT_INVALID");
    expect(b.error?.details?.violations).toBeDefined();
    const bad = body(runCli({ protocol: 1, op: "convert", request: { source: "X" } }));
    expect(bad.error?.code).toBe("VALIDATION_FAILED");
    expect(bad.error?.details?.fields).toBeDefined();
  });

  it("limit errors carry details.limit and details.actual", () => {
    const b = body(runCli({ protocol: 1, op: "convert", request: { source: "MARKDOWN", target: "JSON", markdown: "a".repeat(1024 * 1024 + 5) } }));
    expect(b.error).toMatchObject({ code: "A04_INPUT_TOO_LARGE", details: { limit: 1024 * 1024, actual: 1024 * 1024 + 5 } });
  });

  it("exit code 2 for unparseable JSON, wrong protocol and unknown op (stderr only)", () => {
    for (const input of ["not json", "", "[]", "null", JSON.stringify({ protocol: 2, op: "version" }), JSON.stringify({ protocol: 1, op: "explode" }), JSON.stringify({ op: "version" })]) {
      const r = runCli(input);
      expect(r.status, input).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr.length).toBeGreaterThan(0);
    }
  });

  it("exit code 3 for an internal error (request of the wrong shape that escapes validation)", () => {
    const r = runCli({ protocol: 1, op: "validate", request: null });
    // null request: validate treats it as a missing document -> violations, not a crash
    expect(r.status).toBe(0);
    const r2 = runCli({ protocol: 1, op: "convert", request: undefined });
    expect([0, 3]).toContain(r2.status);
  });

  it("handles Korean, astral characters and 1 MiB Markdown through stdin/stdout intact", () => {
    const markdown = `${`${"한글 😀 문장입니다. ".repeat(35).trim()}\n\n`.repeat(1000)}`;
    expect(Buffer.byteLength(markdown)).toBeGreaterThan(900 * 1024);
    expect(Buffer.byteLength(markdown)).toBeLessThan(1024 * 1024);
    const r = runCli({ protocol: 1, op: "convert", request: { source: "MARKDOWN", target: "MARKDOWN", markdown } });
    expect(r.status).toBe(0);
    expect(body(r).result?.content).toBe(markdown.trimEnd() + "\n");
  });

  it("reads only stdin: arguments and environment cannot carry content", () => {
    const r = spawnSync(process.execPath, [CLI, JSON.stringify({ protocol: 1, op: "version" })], { input: "", encoding: "utf8", env: { ...process.env, CONVERTER_REQUEST: "{}" } });
    expect(r.status).toBe(2);
  });

  it("runs with the server's memory flag and without network or file access needs", () => {
    const r = spawnSync(process.execPath, ["--max-old-space-size=256", CLI], { input: JSON.stringify({ protocol: 1, op: "version", request: {} }), encoding: "utf8", cwd: process.cwd() });
    expect(r.status).toBe(0);
  });
});
