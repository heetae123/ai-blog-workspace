// Builds dist/: ESM library (dist/index.js + dist/types/*.d.ts) and the server CLI (dist/cli.mjs).
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
rmSync(join(root, "dist"), { recursive: true, force: true });

await build({
  entryPoints: [join(root, "src/index.ts")],
  outfile: join(root, "dist/index.js"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2023",
  mainFields: ["module", "main"],
  legalComments: "none",
});
await build({
  entryPoints: [join(root, "src/cli.ts")],
  outfile: join(root, "dist/cli.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  legalComments: "none",
});
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tsc, "-p", join(root, "tsconfig.build.json")], { cwd: root, stdio: "inherit" });
