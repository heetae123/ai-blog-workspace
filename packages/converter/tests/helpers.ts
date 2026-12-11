import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES = join(ROOT, "fixtures");
export const CLI = join(ROOT, "dist", "cli.mjs");
const SCHEMA_DIR = join(ROOT, "..", "..", "docs", "contracts", "schemas");

// ajv ships CommonJS with a `default` export; under ESM interop the constructor is on `.default`.
const Ajv = (Ajv2020 as unknown as { default: typeof Ajv2020 }).default ?? Ajv2020;
const ajv = new Ajv({ strict: false, allErrors: true });
const addFormatsFn = (addFormats as unknown as { default?: (a: unknown) => void }).default ?? (addFormats as unknown as (a: unknown) => void);
addFormatsFn(ajv);
for (const file of readdirSync(SCHEMA_DIR).filter((f) => f.endsWith(".json"))) {
  ajv.addSchema(JSON.parse(readFileSync(join(SCHEMA_DIR, file), "utf8")));
}

/** Validates `value` against docs/contracts/schemas/<name>; returns error text or null. */
export function schemaErrors(name: string, value: unknown): string | null {
  const validate = ajv.getSchema(`https://ai-blog-workspace.invalid/contracts/v1/${name}`);
  if (!validate) throw new Error(`schema ${name} not found`);
  return validate(value) ? null : ajv.errorsText(validate.errors);
}

export interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function runCli(input: string | object): CliRun {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  const r = spawnSync(process.execPath, [CLI], { input: text, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function readText(...parts: string[]): string {
  return readFileSync(join(...parts), "utf8");
}

export function fixtureNames(): string[] {
  return readdirSync(FIXTURES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}
