// Regenerates the expected golden files in fixtures/<name>/ from the CURRENT converter.
// Review the diff by hand before committing: the golden files are the contract.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convert } from "../dist/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

for (const name of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
  const dir = join(root, name);
  let toJson;
  let toMd;
  let toHtml;
  if (existsSync(join(dir, "input.md"))) {
    const markdown = readFileSync(join(dir, "input.md"), "utf8");
    toJson = convert({ source: "MARKDOWN", target: "JSON", markdown });
    toMd = convert({ source: "MARKDOWN", target: "MARKDOWN", markdown });
    toHtml = convert({ source: "MARKDOWN", target: "HTML", markdown });
    writeFileSync(join(dir, "document.json"), json(toJson.document));
    writeFileSync(join(dir, "warnings.json"), json(toJson.warnings));
    writeFileSync(join(dir, "warnings.md.json"), json(toMd.warnings));
  } else if (existsSync(join(dir, "input.json"))) {
    const document = JSON.parse(readFileSync(join(dir, "input.json"), "utf8"));
    toJson = convert({ source: "JSON", target: "JSON", document });
    toMd = convert({ source: "JSON", target: "MARKDOWN", document });
    toHtml = convert({ source: "JSON", target: "HTML", document });
    writeFileSync(join(dir, "document.json"), json(toJson.document));
    writeFileSync(join(dir, "warnings.json"), json(toJson.warnings));
    writeFileSync(join(dir, "warnings.md.json"), json(toMd.warnings));
  } else continue;
  writeFileSync(join(dir, "output.md"), toMd.content);
  writeFileSync(join(dir, "output.html"), `${toHtml.content}\n`);
  console.log("updated", name);
}
