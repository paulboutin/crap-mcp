import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, git, policy, repository } from "../src/files.ts";
import { evidence, fingerprint, type Receipt } from "../src/coverage.ts";
import { adapter, grammarVersions } from "../src/languages.ts";
import { parse } from "../src/syntax.ts";
import { scan, saved } from "../src/scan.ts";
import { Desk } from "../src/service.ts";
import { record } from "../src/record.ts";

const source = `// Unicode before the function: café 🌱
export function choose(items: readonly import("./types.js").Item[]) {
  function enabled(item: import("./types.js").Item) {
    if (item.enabled) return true;
    return false;
  }
  if (items.length === 0) return false;
  return enabled(items[0]);
}`;

test("inline import arrays preserve function boundaries, original hashes and coverage ownership", () => {
  for (const ext of ["ts", "mts", "cts", "tsx"]) {
    const file = "a." + ext;
    const [outer, inner] = parse(file, source);
    assert.deepEqual(
      [outer, inner].map((r) => [r.symbol, r.start, r.end, r.complexity]),
      [
        ["choose", 2, 9, 2],
        ["choose.enabled", 3, 6, 2],
      ],
    );
    assert.equal(
      outer.hash,
      digest(source.slice(source.indexOf("export ") + 7)),
    );
    assert.equal(
      inner.hash,
      digest(
        source.slice(
          source.indexOf("function enabled"),
          source.indexOf("\n  if (items"),
        ),
      ),
    );
    assert.deepEqual(outer.omit, [[3, 6]]);

    const run: Receipt = {
      suite: "unit",
      snapshot: "s",
      at: "now",
      run: "r",
      files: {
        [file]: [
          [4, 0],
          [5, 0],
          [7, 1],
          [8, 1],
        ],
      },
    };

    assert.equal(evidence(outer, file, "s", "unit", run).percent, 100);
    assert.equal(evidence(inner, file, "s", "unit", run).percent, 0);
    assert.equal(
      evidence(outer, file, "s", "other", run).status,
      "wrong-suite",
    );
    assert.equal(evidence(outer, file, "changed", "unit", run).status, "stale");
    assert.equal(evidence(outer, file, "s", "unit").percent, null);
    assert.equal(evidence(outer, "missing.ts", "s", "unit", run).percent, null);
  }
});

test("import arrays compose with existing types without rewriting runtime imports or accepting broken bodies", () => {
  for (const ext of ["ts", "tsx"]) {
    for (const type of [
      'import("./types.js").Item[]',
      'readonly import("./types.js").Item[]',
      'import("./types.js").Item[][]',
      'import("./types.js").Item["value"]',
      'import("./types.js").Item[] | null',
      'typeof import("./types.js").Item[]',
    ]) {
      assert.deepEqual(parse("a." + ext, `type Items = ${type};`), []);
      assert.equal(
        parse("a." + ext, `function f(items: ${type}) { return items; }`)[0]
          .complexity,
        1,
      );
    }

    const runtime =
      'async function load() { return (await import("./types.js")).items[0]; }';

    assert.equal(parse("a." + ext, runtime)[0].hash, digest(runtime));
    assert.throws(
      () => parse("a." + ext, source.replace("return false;", "return ( ;")),
      /unsupported grammar/,
    );
    assert.throws(
      () =>
        parse(
          "a." + ext,
          source.replace('import("./types.js")', 'import("./types.js"'),
        ),
      /unsupported grammar/,
    );
    // Generic and parenthesized import types still fail closed.
    assert.throws(
      () =>
        parse(
          "a." + ext,
          'type Items = readonly (import("./types.js").Item)[];',
        ),
      /unsupported grammar/,
    );
    assert.throws(
      () =>
        parse("a." + ext, 'type Items = import("./types.js").Item<string>[];'),
      /unsupported grammar/,
    );
  }

  assert.equal(
    parse(
      "a.tsx",
      'function View(items: readonly import("./types.js").Item[]) { return <span>{items.length}</span>; }',
    )[0].complexity,
    1,
  );
});

test("real Node coverage binds imported array functions; grammar updates invalidate evidence and preserve saved snapshots", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "crap-import-array-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  writeFileSync(join(root, ".gitignore"), "coverage.info\n");
  writeFileSync(join(root, "a.ts"), source);
  writeFileSync(
    join(root, "guard.mjs"),
    `import assert from "node:assert/strict";
import { choose } from "./a.ts";
assert.equal(choose([]), false);
assert.equal(choose([{enabled: true}]), true);
assert.equal(choose([{enabled: false}]), false);
`,
  );

  const args = [
    "--experimental-test-coverage",
    "--test-coverage-include=**/a.ts",
    "--test-reporter=lcov",
    "--test-reporter-destination=coverage.info",
    "--test",
    "guard.mjs",
  ];

  writeFileSync(
    join(root, "run.cjs"),
    `delete process.env.NODE_TEST_CONTEXT;
const result = require("node:child_process").spawnSync(process.execPath, ${JSON.stringify(args)}, {stdio: "inherit"});
process.exitCode = result.status ?? 1;
`,
  );
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      suite: "import-array",
      command: [process.execPath, "run.cjs"],
    }),
  );
  const repo = repository(root);
  record(repo, "coverage.info", process.execPath, ["run.cjs"]);
  const before = await scan(repo, { done: 0, total: 0 }, new Map());
  assert.deepEqual(before.skipped, []);
  assert.deepEqual(
    before.rows.map((r) => [r.symbol, r.coverage.percent, r.score]),
    [
      ["choose", 100, 2],
      ["choose.enabled", 100, 2],
    ],
  );
  const savedBytes = readFileSync(join(repo.store, before.id + ".json"));

  const oldInput = fingerprint(repo),
    oldPolicy = policy(repo);

  const pack = adapter("typescript"),
    version = pack.version;

  try {
    pack.version = digest(version + "synthetic upgrade");
    assert.notEqual(fingerprint(repo), oldInput);
    assert.notEqual(policy(repo), oldPolicy);
    const desk = new Desk(repo, false);
    assert.throws(() => desk.base(undefined, before.id), /policy differs/);
    const after = await desk.current();
    assert.notEqual(after.id, before.id);
    assert.ok(
      after.rows.every(
        (row) => row.score === null && row.coverage.status === "stale",
      ),
    );
    assert.deepEqual(saved(repo, before.id), before);
    assert.deepEqual(
      readFileSync(join(repo.store, before.id + ".json")),
      savedBytes,
    );
  } finally {
    pack.version = version;
  }

  assert.throws(() => grammarVersions(["missing-pack"]), /Unknown language/);
  const versions = grammarVersions([]);
  assert.ok(versions.includes(version));
  assert.ok(!versions.includes(adapter("javascript").version));
  assert.ok(
    grammarVersions(["javascript"]).includes(adapter("javascript").version),
  );
});
