# @aibw/converter

Shared document converter of AI Blog Workspace (A04): Markdown (GFM + `$…$` math + ```` ```mermaid ````
+ GitHub alerts + `asset://<uuid>`) <-> Tiptap JSON `Document` <-> allow-listed HTML. Pure, synchronous,
no DOM and no Node API in the library (`src/`). Contract: `docs/contracts/MODULE_CONTRACTS.md` section 9.

- Browser: import `convert`, `validateDocument`, `canonicalize`, `sha256Hex`, `CONVERTER_VERSION` from
  `@aibw/converter` (alias to `packages/converter/dist/index.js`; types in `dist/types/index.d.ts`).
- Server: `node packages/converter/dist/cli.mjs` reads one JSON request on stdin and writes one JSON
  response on stdout (protocol in section 9.6). The Django bridge is `backend/apps/converter`.

`dist/` is **not committed**. Build it before running the backend, the frontend or the CLI:

```
cd packages/converter
npm ci
npm run build        # dist/index.js, dist/cli.mjs, dist/types/*.d.ts
npm run typecheck
npm test             # Vitest; builds first (global setup) and runs the real CLI
npm run fixtures:update   # regenerate golden files in fixtures/ (review the diff by hand!)
```

Version: `CONVERTER_VERSION` is `<package.json version>+schema.<schema_version>`; any change that alters
output for the same input is a minor bump (keep `src/version.ts` and `package.json` equal; a test checks it).

Known limits of the Markdown round trip (INFO/WARNING-free documents are otherwise stable):
bold+italic runs that directly touch other differently marked runs (`***a**b*`) are ambiguous in
CommonMark; emphasis whose inner edge is punctuation and whose outer neighbour is a letter
(`**"a"**b`) is not recognised by CommonMark/GitHub either; `$x$1` (digit right after a closing `$`)
is not math.
