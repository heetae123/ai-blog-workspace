import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalize, convert, sha256Hex } from "../src/index.js";
import type { Document } from "../src/index.js";
import { genDocument } from "./gen.js";

const nodeSha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

describe("A04-R01 sha256", () => {
  it("matches the FIPS 180-4 vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  it("equals node:crypto for Korean text, astral characters and lone surrogates", () => {
    for (const text of ["한글 문서", "😀 emoji", "a\ud800b", "\udc00", "x".repeat(55), "x".repeat(56), "x".repeat(64), "가".repeat(100)]) {
      expect(sha256Hex(text)).toBe(nodeSha(text));
    }
  });
});

describe("A04-R01 canonicalize (RFC 8785)", () => {
  it("sorts keys by UTF-16 code units", () => {
    const value = { "\u20ac": 1, "\r": 2, "\ufb33": 3, "1": 4, "\ud83d\ude00": 5, "\u0080": 6, ö: 7 };
    expect(canonicalize(value)).toBe('{"\\r":2,"1":4,"\u0080":6,"ö":7,"\u20ac":1,"\ud83d\ude00":5,"\ufb33":3}');
  });

  it("serializes numbers, strings, null and nesting like ECMAScript JSON", () => {
    expect(canonicalize({ b: [1e30, 4.5, 0.002, -0, 1e-7], a: "x\n\"\\\u0001", c: null, d: true })).toBe(
      '{"a":"x\\n\\"\\\\\\u0001","b":[1e+30,4.5,0.002,0,1e-7],"c":null,"d":true}',
    );
  });

  it("drops undefined members and rejects non-finite numbers", () => {
    expect(canonicalize({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => canonicalize({ a: Number.NaN })).toThrow();
  });
});

describe("A04-R01 source/output hash", () => {
  const doc: Document = {
    schema_version: 1,
    doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "해시" }] }] },
    asset_ids: [],
  };

  it("is deterministic and independent of key order", () => {
    const reordered = JSON.parse(`{"asset_ids":[],"doc":{"content":[{"content":[{"text":"해시","type":"text"}],"type":"paragraph"}],"type":"doc"},"schema_version":1}`) as Document;
    const a = convert({ source: "JSON", target: "MARKDOWN", document: doc });
    const b = convert({ source: "JSON", target: "MARKDOWN", document: reordered });
    expect(a.source_hash).toBe(b.source_hash);
    expect(a.source_hash).toBe(nodeSha(canonicalize(doc)));
    expect(a.output_hash).toBe(nodeSha(a.content as string));
    expect(convert({ source: "JSON", target: "MARKDOWN", document: doc })).toEqual(a);
  });

  it("changes when the content changes", () => {
    const other = structuredClone(doc);
    (other.doc.content?.[0]?.content?.[0] as { text: string }).text = "해시2";
    expect(convert({ source: "JSON", target: "JSON", document: other }).source_hash).not.toBe(
      convert({ source: "JSON", target: "JSON", document: doc }).source_hash,
    );
  });

  it("hashes Markdown after CRLF/CR -> LF and the JSON output canonically", () => {
    const lf = convert({ source: "MARKDOWN", target: "JSON", markdown: "a\nb\n" });
    const crlf = convert({ source: "MARKDOWN", target: "JSON", markdown: "a\r\nb\r\n" });
    const cr = convert({ source: "MARKDOWN", target: "JSON", markdown: "a\rb\r" });
    expect(crlf.source_hash).toBe(lf.source_hash);
    expect(cr.source_hash).toBe(lf.source_hash);
    expect(lf.source_hash).toBe(nodeSha("a\nb\n"));
    expect(lf.output_hash).toBe(nodeSha(canonicalize(lf.document)));
  });

  it("gives equal hashes for random documents in two runs", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const d = genDocument(seed);
      expect(convert({ source: "JSON", target: "JSON", document: d }).source_hash).toBe(nodeSha(canonicalize(d)));
    }
  });
});
