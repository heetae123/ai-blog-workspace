import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "./helpers.js";

/** Tests that run the real CLI and the dist bundle need a fresh build. */
export default function setup(): void {
  execFileSync(process.execPath, [join(ROOT, "scripts", "build.mjs")], { cwd: ROOT, stdio: "inherit" });
}
