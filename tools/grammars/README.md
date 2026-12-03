# Bundled TypeScript grammar repair

The TypeScript and TSX binaries in `languages/core/` are built from
`tree-sitter-typescript` **0.23.2** (upstream tag commit
`f975a621f4e7f532fe322e13c4f79495e0a7b2e7`) and
`tree-sitter-javascript` **0.23.1**, with `import-type-arrays.patch` applied.
The lockfile pins the npm source archives and integrity hashes.

Upstream permits inline import calls/members as `type`, but not `primary_type`,
which is the operand of `array_type` and `lookup_type`. The two-rule move lets
`readonly import("./types.js").Item[]` parse in a type alias, parameter or return
type. It preserves the existing AST node names, source bytes and locations.
There is no source rewriting, ignored error node or compiler fallback.

This is a bounded repair, not complete TypeScript syntax validation. For example,
`import("./types.js").Item<string>[]` and
`readonly (import("./types.js").Item)[]` remain unsupported by this grammar.
Files containing them remain unassessed. Tree-sitter is not a replacement for
TypeScript typechecking.

## Rebuild

From the repository root, with Node and npm on PATH:

```sh
bash tools/grammars/build.sh /tmp/crap-rebuilt-grammars
```

The script installs its pinned tools into a temporary directory, applies the
patch, generates ABI 14 parsers, and builds both WASM files. Tree-sitter CLI
**0.27.2** downloads WASI SDK **34.0** and Binaryen **132** into its user cache
if absent. These are maintainer build tools; users install only the bundled
WASM, with no new runtime package. The recorded build used macOS arm64.
Review the resulting SHA-256 and byte length against `languages/typescript.json`,
`languages/tsx.json` and `languages/javascript.json` (which reuses TSX).

Run `node --test test/import-type-coverage.test.ts` and `npm run check` after
replacing binaries and updating manifests. The synthetic regression covers
function boundaries, hashes, nested coverage, real Node LCOV and invalidation
of old evidence. No application source is embedded in these fixtures.

For the upstream corpus, check out the commit above in a temporary directory,
apply the patch, generate both parsers with the pinned CLI, and run from its root
(the corpus selects the TypeScript or TSX dialect for dialect-specific cases):

```sh
tree-sitter test
```

Keep the upstream MIT notices in `languages/core/TYPESCRIPT-LICENSE` and
`languages/licenses/javascript-LICENSE`. This patch is covered by this
repository's MIT license.

## Measurement continuity

Core and enabled optional grammar manifest versions participate in both the
analysis policy and coverage input fingerprint. An upgrade requires a fresh
check and baseline. Old snapshot files remain unchanged and readable by ID;
comparison across different grammar policies is refused. A newly parsed file
without fresh matched coverage remains unscored. Do not infer its old score
from a neighboring function or substitute zero for missing coverage.
