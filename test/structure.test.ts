import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  renameSync,
  symlinkSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, repository, configSchema } from "../src/files.ts";
import { capturePatterns, latestPatterns } from "../src/pattern-scan.ts";
import { structureMetrics } from "../src/structure-scan.ts";
import { PatternSink, linkPatterns } from "../src/pattern-evidence.ts";
import { fingerprint } from "../src/coverage.ts";
import { projectCheck } from "../src/project-check.ts";
import { checkReport } from "../src/check-report.ts";
import { JSDOM } from "jsdom";
import { renderReport } from "../src/report-view.ts";
import { codeReport } from "../src/code-report.ts";
import { scan } from "../src/scan.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "crap-structure-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");

  return root;
}

function inspect(root: string) {
  const repo = repository(root);
  const sink = new PatternSink(repo, "input", "policy");
  const result = structureMetrics(repo, sink);

  return { result, findings: sink.data.findings };
}

test("structure checks reject misplaced and oversized files without changing CRAP", (t) => {
  const root = mkdtempSync(join(tmpdir(), "crap-structure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  mkdirSync(join(root, "src"));
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      structure: {
        include: ["**/*.ts"],
        allowedPaths: ["src/**"],
        maxLines: 2,
      },
    }),
  );
  writeFileSync(join(root, "wrong.ts"), "export const value = 1;\n");
  writeFileSync(
    join(root, "src/large.ts"),
    "export const a = 1;\n\nexport const b = 2;\nexport const c = 3;\n",
  );
  const before = capturePatterns(repository(root));
  assert.deepEqual(
    before.data.findings
      .filter((f) => f.tool === "CRAP structure")
      .map((f) => f.rule)
      .sort(),
    ["structure/allowed-path", "structure/max-lines"],
  );
  assert.equal(before.lint.rules["structure/max-lines"], 1);
  assert.equal(before.lint.rules["structure/allowed-path"], 1);
  rmSync(join(root, "wrong.ts"));
  writeFileSync(
    join(root, "src/large.ts"),
    "export const a = 1;\n\nexport const b = 2;\n",
  );
  const after = capturePatterns(repository(root));
  assert.equal(
    after.data.findings.filter((f) => f.tool === "CRAP structure").length,
    0,
  );
  assert.equal(after.lint.error, null);
});

test("baseline allowances must shrink and disappear, and do not follow renames", (t) => {
  const root = fixture(t);
  const file = join(root, "large.py");
  const config = join(root, ".crap.json");
  const baseline = new Map([["large.py", 4]]);

  const save = () =>
    writeFileSync(
      config,
      JSON.stringify({
        structure: { maxLines: 2, baseline: Object.fromEntries(baseline) },
      }),
    );

  save();
  writeFileSync(file, "one\ntwo\nthree\nfour\n");
  assert.equal(inspect(root).result?.violations, 0);
  writeFileSync(file, "one\ntwo\nthree\nfour\nfive\n");
  assert.equal(inspect(root).findings[0].rule, "structure/max-lines");
  writeFileSync(file, "one\ntwo\nthree\n");
  assert.match(inspect(root).findings[0].action, /Lower.*3/);
  baseline.set("large.py", 3);
  save();
  assert.equal(inspect(root).result?.violations, 0);
  writeFileSync(file, "one\ntwo\n");
  assert.match(inspect(root).findings[0].action, /Remove/);
  baseline.delete("large.py");
  save();
  assert.equal(inspect(root).result?.violations, 0);
  writeFileSync(file, "one\ntwo\nthree\n");
  assert.equal(inspect(root).findings[0].rule, "structure/max-lines");
  baseline.set("large.py", 3);
  save();
  renameSync(file, join(root, "renamed.py"));
  assert.deepEqual(
    inspect(root)
      .findings.map((f) => f.rule)
      .sort(),
    ["structure/baseline-stale", "structure/max-lines"],
  );
});

test("counting is language-independent, includes comments, and binds custom inputs", (t) => {
  const root = fixture(t);
  const file = join(root, "value.custom");
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      structure: {
        include: ["**/*.custom"],
        maxLines: 2,
        exclude: ["generated/**"],
        overrides: [{ files: "test/**", maxLines: 3 }],
      },
    }),
  );
  writeFileSync(file, "one\r\n \r\n// explanation\r\n");
  const before = fingerprint(repository(root));
  assert.equal(inspect(root).result?.violations, 0);
  writeFileSync(file, "one\r\n \r\n// explanation\r\nthree\r\n");
  assert.notEqual(fingerprint(repository(root)), before);
  assert.equal(
    inspect(root).findings[0].message,
    "3 nonblank lines exceed the 2-line limit.",
  );
  mkdirSync(join(root, "test"));
  mkdirSync(join(root, "generated"));
  writeFileSync(join(root, "test/a.custom"), "one\rtwo\rthree");
  writeFileSync(join(root, "generated/a.custom"), "one\ntwo\nthree\nfour");
  writeFileSync(join(root, "readme.md"), "one\ntwo\nthree\nfour");
  assert.equal(inspect(root).result?.files, 2);
  assert.equal(inspect(root).result?.violations, 1);
});

test("unreadable sources fail explicitly while tracked deletions require only baseline cleanup", (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({ structure: { baseline: { "link.ts": 401 } } }),
  );
  writeFileSync(join(root, "actual.ts"), "export const value = 1;");
  symlinkSync(join(root, "actual.ts"), join(root, "link.ts"));
  const result = inspect(root);
  assert.match(result.result!.error!, /could not be assessed/);
  assert.deepEqual(result.findings.map((f) => f.rule).sort(), [
    "structure/baseline-stale",
    "structure/unreadable",
  ]);
  rmSync(join(root, "link.ts"));
  git(root, "add", "actual.ts");
  rmSync(join(root, "actual.ts"));
  assert.equal(inspect(root).result?.files, 0);
  assert.equal(inspect(root).findings[0].rule, "structure/baseline-stale");
  writeFileSync(join(root, ".crap.json"), JSON.stringify({ structure: {} }));
  assert.equal(inspect(root).result?.violations, 0);
});

test("structure configuration rejects ambiguous paths and invalid limits, and stays opt-in", (t) => {
  for (const path of [
    "../src/**",
    "/src/**",
    "C:/src/**",
    "src\\**",
    "!src/**",
    "src//**",
    "./src/**",
  ])
    assert.equal(
      configSchema.safeParse({ structure: { allowedPaths: [path] } }).success,
      false,
      path,
    );

  for (const maxLines of [0, -1, 1.5])
    assert.equal(
      configSchema.safeParse({ structure: { maxLines } }).success,
      false,
    );

  assert.equal(
    configSchema.safeParse({ structure: { baseline: { "src/*.ts": 500 } } })
      .success,
    false,
  );
  assert.equal(
    configSchema.safeParse({ structure: { allowedPaths: [] } }).success,
    false,
  );
  assert.equal(
    configSchema.safeParse({ structure: { surprise: true } }).success,
    false,
  );
  const root = fixture(t);
  assert.equal(inspect(root).result, undefined);
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      structure: { include: ["**"], exclude: [".crap.json"], maxLines: 1 },
    }),
  );
  writeFileSync(join(root, "constructor"), "one\ntwo");
  assert.equal(inspect(root).findings[0].rule, "structure/max-lines");
});

test("structure violations fail project checks and remain visible as file-level dashboard findings", async (t) => {
  const root = fixture(t);
  writeFileSync(join(root, ".gitignore"), "out.info\n");
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      report: "out.info",
      structure: { maxLines: 1 },
      command: [
        process.execPath,
        "-e",
        "require('fs').writeFileSync('out.info','SF:entry.ts\\nDA:1,1\\nDA:2,1\\nend_of_record\\n')",
      ],
    }),
  );
  writeFileSync(
    join(root, "entry.ts"),
    "export function value() { return 1; }\n\nexport const extra = 2;\n",
  );
  const repo = repository(root);
  const run = await projectCheck(repo, "oversized fixture");
  assert.equal(run.tests, "passed");
  assert.equal(run.outcome, "failed");
  assert.equal(run.lint.rules["structure/max-lines"], 1);
  assert.equal(
    checkReport(repo, run.at).patterns!.findings.find(
      (f) => f.rule === "structure/max-lines",
    )!.owner,
    null,
  );
  const snapshot = await scan(repo, { done: 0, total: 0 }, new Map());
  const report = codeReport(root, snapshot);
  const patterns = latestPatterns(repo, snapshot.input)!;
  report.patterns = linkPatterns(patterns, report.functions);

  const dom = new JSDOM(
    readFileSync(
      new URL("../dashboard/template.html", import.meta.url),
      "utf8",
    ),
  );

  renderReport(dom.window.document, report);
  assert.match(
    dom.window.document.querySelector("#pattern-list")!.textContent!,
    /structure\/max-lines/,
  );
  const oldPolicy = patterns.policy;

  const config = configSchema.parse(
    JSON.parse(readFileSync(join(root, ".crap.json"), "utf8")),
  );

  config.structure!.maxLines = 2;
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  const changedRepo = repository(root);
  assert.equal(latestPatterns(changedRepo, snapshot.input), undefined);
  const passed = await projectCheck(changedRepo, "approved policy change");
  assert.equal(passed.outcome, "passed", JSON.stringify(passed));
  assert.notEqual(
    latestPatterns(changedRepo, fingerprint(changedRepo))!.policy,
    oldPolicy,
  );
});
