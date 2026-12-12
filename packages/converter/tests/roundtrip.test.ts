import { describe, expect, it } from "vitest";
import { convert, validateDocument } from "../src/index.js";
import type { Document } from "../src/index.js";
import { genDocument } from "./gen.js";

function roundTrip(doc: Document): { md: string; back: Document; normalized: Document } {
  const normalized = convert({ source: "JSON", target: "JSON", document: doc }).document as Document;
  const md = convert({ source: "JSON", target: "MARKDOWN", document: doc });
  const back = convert({ source: "MARKDOWN", target: "JSON", markdown: md.content as string }).document as Document;
  return { md: md.content as string, back, normalized };
}

describe("A04-R02 round trip fuzz", () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ_SEEDS ?? 300); seed++) {
    it(`seed ${seed}`, () => {
      const doc = genDocument(seed);
      expect(validateDocument(doc)).toEqual([]);
      const { md, back, normalized } = roundTrip(doc);
      expect(JSON.stringify(back), md).toBe(JSON.stringify(normalized));
    });
  }
});
