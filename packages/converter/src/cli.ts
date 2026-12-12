/** Server CLI (MODULE_CONTRACTS.md 9.6): one JSON request on stdin, one JSON response on stdout. */
import { convert } from "./convert.js";
import { ConverterError } from "./errors.js";
import type { ConversionRequest } from "./types.js";
import { validateDocument } from "./validate.js";
import { CONVERTER_VERSION } from "./version.js";

const PROTOCOL = 1;

async function readStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Uint8Array);
  return Buffer.concat(chunks).toString("utf8");
}

function write(text: string): Promise<void> {
  return new Promise((resolve) => process.stdout.write(text, () => resolve()));
}

async function main(): Promise<number> {
  let message: { protocol?: unknown; op?: unknown; request?: unknown };
  try {
    message = JSON.parse(await readStdin()) as typeof message;
  } catch {
    process.stderr.write("invalid request JSON\n");
    return 2;
  }
  if (typeof message !== "object" || message === null || message.protocol !== PROTOCOL) {
    process.stderr.write("unsupported protocol\n");
    return 2;
  }
  const op = message.op;
  if (op !== "convert" && op !== "validate" && op !== "version") {
    process.stderr.write("unknown op\n");
    return 2;
  }
  try {
    let result: unknown;
    if (op === "convert") result = convert(message.request as ConversionRequest);
    else if (op === "validate") {
      const req = message.request as { document?: unknown } | null;
      result = { violations: validateDocument(req?.document) };
    } else result = { converter_version: CONVERTER_VERSION };
    await write(JSON.stringify({ protocol: PROTOCOL, ok: true, result }));
  } catch (error) {
    if (error instanceof ConverterError) {
      const err: Record<string, unknown> = { code: error.code, message: error.message };
      if (error.details) err.details = error.details;
      await write(JSON.stringify({ protocol: PROTOCOL, ok: false, error: err }));
    } else {
      process.stderr.write(`internal error: ${error instanceof Error ? error.name : "unknown"}\n`);
      return 3;
    }
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 3;
  },
);
