import { UUID_RE } from "./catalog.js";
import { ConverterError } from "./errors.js";
import { canonicalize, sha256Hex, utf8Length } from "./hash.js";
import { documentToHtml } from "./html.js";
import { warningMessage } from "./messages.js";
import { MAX_MARKDOWN_BYTES } from "./limits.js";
import { serializeMarkdown } from "./markdown-serialize.js";
import { parseMarkdown } from "./markdown-parse.js";
import { normalizeDocument } from "./normalize.js";
import type { ConversionRequest, ConversionResult, Document, Profile, Target, Warning } from "./types.js";
import { validateDocument } from "./validate.js";
import { CONVERTER_VERSION } from "./version.js";

type Fields = Record<string, string[]>;

function fail(fields: Fields): never {
  throw new ConverterError("VALIDATION_FAILED", "Invalid conversion request", { fields });
}

const REQUEST_KEYS = ["source", "target", "document", "markdown", "profile", "asset_paths"];
const ASSET_PATH_RE = /^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[^\\\s]+$/;

function checkRequest(req: unknown): { profile: Profile; assetPaths: Record<string, string> } {
  if (typeof req !== "object" || req === null || Array.isArray(req)) fail({ non_field_errors: ["request must be an object"] });
  const r = req as Record<string, unknown>;
  const fields: Fields = {};
  const add = (k: string, m: string): void => {
    (fields[k] ??= []).push(m);
  };
  for (const k of Object.keys(r)) if (!REQUEST_KEYS.includes(k)) add(k, "unknown field");
  if (r.source !== "JSON" && r.source !== "MARKDOWN") add("source", "must be JSON or MARKDOWN");
  if (r.target !== "JSON" && r.target !== "MARKDOWN" && r.target !== "HTML") add("target", "must be JSON, MARKDOWN or HTML");
  if (r.source === "JSON") {
    if (r.document === undefined) add("document", "required when source is JSON");
    else if (typeof r.document !== "object" || r.document === null || Array.isArray(r.document)) add("document", "must be an object");
    if (r.markdown !== undefined) add("markdown", "not allowed when source is JSON");
  } else if (r.source === "MARKDOWN") {
    if (r.markdown === undefined) add("markdown", "required when source is MARKDOWN");
    else if (typeof r.markdown !== "string") add("markdown", "must be a string");
    if (r.document !== undefined) add("document", "not allowed when source is MARKDOWN");
  }
  let profile: Profile = "DEFAULT";
  if (r.profile !== undefined) {
    if (r.profile !== "DEFAULT" && r.profile !== "GITHUB_REPOSITORY_VIEW") add("profile", "must be DEFAULT or GITHUB_REPOSITORY_VIEW");
    else profile = r.profile;
  }
  const assetPaths: Record<string, string> = {};
  if (profile === "GITHUB_REPOSITORY_VIEW") {
    if (r.target !== undefined && r.target !== "MARKDOWN") add("profile", "GITHUB_REPOSITORY_VIEW requires target MARKDOWN");
    if (r.asset_paths !== undefined) {
      if (typeof r.asset_paths !== "object" || r.asset_paths === null || Array.isArray(r.asset_paths)) add("asset_paths", "must be an object");
      else {
        for (const [id, path] of Object.entries(r.asset_paths as Record<string, unknown>)) {
          if (!UUID_RE.test(id)) add("asset_paths", `key ${id} is not a UUID`);
          else if (typeof path !== "string" || path.length > 512 || !ASSET_PATH_RE.test(path)) add("asset_paths", `path for ${id} is not a safe relative path`);
          else assetPaths[id.toLowerCase()] = path;
        }
      }
    }
  } else if (r.asset_paths !== undefined) add("asset_paths", "only allowed with profile GITHUB_REPOSITORY_VIEW");
  if (Object.keys(fields).length > 0) fail(fields);
  return { profile, assetPaths };
}

function checkMarkdownSize(markdown: string): void {
  const bytes = utf8Length(markdown);
  if (bytes > MAX_MARKDOWN_BYTES) {
    throw new ConverterError("A04_INPUT_TOO_LARGE", "markdown exceeds the limit", {
      what: "markdown_bytes",
      limit: MAX_MARKDOWN_BYTES,
      actual: bytes,
    });
  }
}

function assertValid(document: unknown): asserts document is Document {
  const violations = validateDocument(document);
  if (violations.length > 0) {
    throw new ConverterError("A04_DOCUMENT_INVALID", "Document violates the node/mark catalog", { violations });
  }
}

/**
 * Synchronous pure conversion. Limit and catalog violations throw ConverterError
 * (A04_INPUT_TOO_LARGE, A04_DOCUMENT_INVALID, VALIDATION_FAILED); loss is reported as warnings.
 */
export function convert(request: ConversionRequest): ConversionResult {
  const { profile, assetPaths } = checkRequest(request);
  const target: Target = request.target;
  let warnings: Warning[] = [];
  let sourceHash: string;
  let document: Document;

  if (request.source === "JSON") {
    assertValid(request.document);
    sourceHash = sha256Hex(canonicalize(request.document));
    document = request.document;
  } else {
    const markdown = request.markdown as string;
    checkMarkdownSize(markdown);
    sourceHash = sha256Hex(markdown.replace(/\r\n?/g, "\n"));
    const parsed = parseMarkdown(markdown);
    document = parsed.document;
    warnings = parsed.warnings;
  }

  const base = { target, profile, source_hash: sourceHash, converter_version: CONVERTER_VERSION };
  const finish = (content: string | null, doc: Document | null): ConversionResult => {
    const blocked = warnings.some((w) => w.severity === "BLOCKING");
    if (blocked) return { ...base, warnings, blocked: true };
    if (target === "JSON" && doc) {
      return { ...base, warnings, blocked: false, document: doc, output_hash: sha256Hex(canonicalize(doc)) };
    }
    return { ...base, warnings, blocked: false, content: content as string, output_hash: sha256Hex(content as string) };
  };

  if (target === "JSON") {
    if (request.source === "MARKDOWN") return finish(null, document);
    const ws: string[] = [];
    const normalized = normalizeDocument(document, { onWhitespaceChange: (p) => ws.push(p) });
    for (const p of [...new Set(ws)]) {
      warnings.push({ severity: "INFO", code: "A04_WHITESPACE_NORMALIZED", path: p, message: warningMessage("A04_WHITESPACE_NORMALIZED") });
    }
    return finish(null, normalized);
  }
  if (target === "HTML") return finish(documentToHtml(document), null);

  const result = serializeMarkdown(document, { profile, assetPaths });
  if (request.source === "MARKDOWN") {
    // Source positions are not tracked through parsing: paths of serializer warnings are whole-document.
    for (const w of result.warnings) warnings.push({ ...w, path: "" });
  } else warnings.push(...result.warnings);
  return finish(result.content, null);
}
