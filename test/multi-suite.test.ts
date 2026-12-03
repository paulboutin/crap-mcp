import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  chmodSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { git, repository } from "../src/files.ts";
import { record } from "../src/record.ts";
import { receipt, fingerprint } from "../src/coverage.ts";
import { coveragePlan } from "../src/coverage-plan.ts";
import { reportHash } from "../src/coverage-report.ts";
import { scan } from "../src/scan.ts";
import { projectCheck } from "../src/project-check.ts";
import { createServer } from "../src/service.ts";

function commit(root: string) {
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
}

function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "crap-suites-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");

  for (const dir of ["relay", "native", "coverage"]) mkdirSync(join(root, dir));
  writeFileSync(join(root, ".gitignore"), "coverage/\nmode\n");
  writeFileSync(
    join(root, "relay/a.ts"),
    "export function choose(x: boolean) {\n  if (x) return 1;\n\n  return 0;\n}\n",
  );
  writeFileSync(
    join(root, "native/b.swift"),
    "func choose(_ x: Bool) -> Int {\n  if x { return 1 }\n  return 0\n}\n",
  );
  writeFileSync(
    join(root, "runner.cjs"),
    `const fs = require('node:fs');
const cp = require('node:child_process');
const suite = process.argv[2];
const mode = fs.existsSync('mode') ? fs.readFileSync('mode', 'utf8') : '';

if (mode === 'fail-' + suite) process.exit(7);

if (mode === 'noop-' + suite) process.exit(0);

if (mode === 'edit-' + suite) fs.appendFileSync('relay/a.ts', ' ');

if (mode === 'head-' + suite) cp.execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'during suite']);
const own = suite === 'relay' ? 'relay/a.ts' : 'native/b.swift';
const other = suite === 'relay' ? 'native/b.swift' : 'relay/a.ts';
const hits = suite === 'relay' ? 1 : 0;

fs.writeFileSync('coverage/' + suite + '.info', 'SF:' + own + '\\nDA:2,' + hits + '\\nDA:3,' + hits + '\\nend_of_record\\nSF:' + other + '\\nDA:2,99\\nend_of_record\\n');

if (mode === 'tamper-' + suite) fs.appendFileSync('coverage/relay.info', '\\n');
`,
  );

  const config = {
    suite: "relay-unit",
    command: [process.execPath, "runner.cjs", "relay"],
    report: "coverage/relay.info",
    additionalSuites: [
      {
        suite: "native-unit",
        command: [process.execPath, "runner.cjs", "native"],
        report: "coverage/native.info",
        include: ["native/"],
        toolchain: [process.execPath, "--version"],
      },
    ],
  };

  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  commit(root);

  return { root, config };
}

function run(root: string) {
  const repo = repository(root);

  return record(
    repo,
    repo.config.report!,
    repo.config.command![0],
    repo.config.command!.slice(1),
  );
}

async function current(root: string) {
  return scan(repository(root), { done: 0, total: 0 }, new Map());
}

test("multiple suites keep disjoint coverage, immutable provenance and a combined chat report", async (t) => {
  const { root, config } = fixture(t);
  const repo = repository(root);
  const baseline = await current(root);

  const checked = await projectCheck(
    repo,
    "synthetic mixed-language protocol proof",
  );

  assert.equal(checked.tests, "passed", checked.error ?? "");
  assert.equal(checked.metrics?.measured, 2);
  assert.deepEqual(
    checked.coverageSuites?.map((s) => s.status),
    ["passed", "passed"],
  );
  const result = receipt(repo)!;
  assert.equal(result.suite, "relay-unit + native-unit");
  assert.equal(result.group?.commit, git(root, "rev-parse", "HEAD").trim());
  assert.equal(result.group?.input, fingerprint(repo));
  assert.equal(result.group?.suites[1].toolchain, process.version);
  assert.deepEqual(
    result.group?.suites[1].command,
    config.additionalSuites[0].command,
  );
  assert.match(result.group!.suites[1].reportHash!, /^[a-f0-9]{64}$/);
  assert.equal(
    existsSync(join(repo.local, "coverage-runs", result.run + ".json")),
    true,
  );
  const now = await current(root);
  assert.equal(now.complete, true);
  const native = now.rows.find((h) => h.file === "native/b.swift")!;
  const relay = now.rows.find((h) => h.file === "relay/a.ts")!;
  assert.equal(native.coverage.suite, "native-unit");
  assert.equal(native.coverage.percent, 0);
  assert.equal(native.score, 6);
  assert.equal(relay.coverage.suite, "relay-unit");
  assert.equal(relay.coverage.percent, 100);
  assert.equal(relay.score, 2);
  const server = createServer(repo);
  const client = new Client({ name: "suite-proof", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);

  try {
    const card = await client.callTool({
      name: "review_changes",
      arguments: { snapshot: baseline.id, format: "markdown" },
    });

    assert.equal(card.isError, undefined);
    assert.match(JSON.stringify(card.content), /Coverage suites/);
    assert.match(JSON.stringify(card.content), /native-unit.*Passed/);
    assert.match(JSON.stringify(card.content), /relay-unit.*Passed/);
  } finally {
    await client.close();
  }

  git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-m",
    "new head",
  );
  assert.ok(
    (await current(root)).rows.every((h) => h.coverage.status === "stale"),
  );
});

test("failed, reused, mutating and tampered suite attempts cannot reuse an earlier combined pass", async (t) => {
  const { root } = fixture(t);
  const repo = repository(root);
  mkdirSync(join(repo.local, "coverage-lock"), { recursive: true });
  assert.throws(() => run(root), /coverage-lock/);
  rmSync(join(repo.local, "coverage-lock"), { recursive: true });
  const accepted = run(root);
  const bytes = readFileSync(join(repo.local, "coverage.json"), "utf8");

  for (const mode of [
    "fail-relay",
    "fail-native",
    "noop-native",
    "edit-native",
    "head-native",
    "tamper-native",
  ]) {
    writeFileSync(join(root, "mode"), mode);
    assert.throws(() => run(root), /did not pass|new report|changed/);
    assert.equal(
      readFileSync(join(repo.local, "coverage.json"), "utf8"),
      bytes,
    );
    assert.notEqual(receipt(repo)?.run, accepted.run);
    assert.ok((await current(root)).rows.every((h) => h.score === null));
    git(root, "checkout", "--", "relay/a.ts");
  }

  writeFileSync(join(root, "mode"), "");
  const recovered = run(root);
  assert.notEqual(recovered.run, accepted.run);
  assert.ok((await current(root)).rows.every((h) => h.score !== null));
  writeFileSync(
    join(root, "native/build.pbxproj"),
    "changed build configuration",
  );
  assert.ok(
    (await current(root)).rows.every((h) => h.coverage.status === "stale"),
  );
  assert.throws(() => run(root), /clean committed/);
});

test("suite configuration cannot substitute commands, overlap ownership, reuse bundle paths or hide parser omissions", async (t) => {
  const { root, config } = fixture(t);
  let repo = repository(root);
  assert.throws(
    () => record(repo, config.report, process.execPath, ["-e", "void 0"]),
    /designated suite/,
  );
  assert.throws(
    () =>
      record(
        repo,
        "coverage/other.info",
        config.command[0],
        config.command.slice(1),
      ),
    /configured primary/,
  );
  assert.throws(
    () =>
      coveragePlan({
        ...repo,
        config: {
          ...repo.config,
          additionalSuites: [
            { ...config.additionalSuites[0], suite: config.suite },
          ],
        },
      }),
    /unique/,
  );
  assert.throws(
    () =>
      coveragePlan({
        ...repo,
        config: {
          ...repo.config,
          additionalSuites: [
            { ...config.additionalSuites[0], report: config.report },
          ],
        },
      }),
    /separate reports/,
  );
  assert.throws(
    () =>
      coveragePlan({
        ...repo,
        config: {
          ...repo.config,
          additionalSuites: [
            {
              ...config.additionalSuites[0],
              include: ["native/", "native/nested/"],
            },
          ],
        },
      }),
    /overlap/,
  );
  config.additionalSuites[0].report = "coverage/native.xcresult";
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  commit(root);
  mkdirSync(join(root, config.additionalSuites[0].report));
  assert.throws(() => run(root), /absent result bundle/);
  config.additionalSuites[0].report = "coverage/native.info";
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  writeFileSync(join(root, "native/unsupported.swift"), "func !!!\n");
  commit(root);
  repo = repository(root);

  const attempt = await projectCheck(
    repo,
    "unsupported source remains explicit",
  );

  assert.equal(attempt.tests, "passed", attempt.error ?? "");
  assert.equal(attempt.metrics?.skipped, 1);
  assert.notEqual(attempt.outcome, "passed");
  assert.equal(
    (await current(root)).skipped[0].file,
    "native/unsupported.swift",
  );
  const path = join(root, "coverage/native.xcresult/archive");
  writeFileSync(path, "prefix".repeat(100000) + "first");
  const hash = reportHash(join(root, "coverage/native.xcresult"));
  writeFileSync(path, "prefix".repeat(100000) + "second");
  assert.notEqual(reportHash(join(root, "coverage/native.xcresult")), hash);
});

test("fresh xcresult bundles use the xccov archive boundary; changing a toolchain rejects the run", async (t) => {
  const { root, config } = fixture(t);
  mkdirSync(join(root, "mock-bin"));
  const mock = join(root, "mock-bin", "xcrun");
  writeFileSync(
    mock,
    `#!/bin/sh
exec '${process.execPath}' '${join(root, "mock-xccov.cjs")}' "$@"
`,
  );
  chmodSync(mock, 0o755);
  writeFileSync(
    join(root, "mock-xccov.cjs"),
    `const fs = require('node:fs');
const assert = require('node:assert/strict');

assert.deepEqual(process.argv.slice(2, 6), ['xccov', 'view', '--archive', '--json']);
process.stdout.write(fs.readFileSync(process.argv[6] + '/archive.json', 'utf8'));
`,
  );
  writeFileSync(
    join(root, "bundle.cjs"),
    `const fs = require('node:fs');

fs.mkdirSync('coverage/native.xcresult');
fs.writeFileSync('coverage/native.xcresult/archive.json', JSON.stringify({ 'native/b.swift': [{ line: 2, isExecutable: true, executionCount: 1 }, { line: 3, isExecutable: true, executionCount: 1 }] }));
`,
  );
  config.additionalSuites[0].command = [process.execPath, "bundle.cjs"];
  config.additionalSuites[0].report = "coverage/native.xcresult";
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  commit(root);
  const originalPath = process.env.PATH;
  process.env.PATH = join(root, "mock-bin") + ":" + originalPath;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  run(root);
  const snapshot = await current(root);
  assert.equal(
    snapshot.rows.find((row) => row.file === "native/b.swift")!.coverage
      .percent,
    100,
  );
  assert.throws(() => run(root), /absent result bundle/);
  const saved = receipt(repository(root))!;
  assert.equal(
    saved.group!.suites[1].reportHash,
    reportHash(join(root, "coverage/native.xcresult")),
  );
  symlinkSync(
    join(root, "native/b.swift"),
    join(root, "coverage/native.xcresult/link"),
  );
  assert.throws(
    () => reportHash(join(root, "coverage/native.xcresult")),
    /symlinks/,
  );
  rmSync(join(root, "coverage/native.xcresult"), { recursive: true });
  config.additionalSuites[0].toolchain = [
    process.execPath,
    "-e",
    "console.log(require('fs').existsSync('coverage/native.xcresult') ? 'changed' : 'initial')",
  ];
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  commit(root);
  assert.throws(() => run(root), /Toolchain changed/);
  assert.ok((await current(root)).rows.every((row) => row.score === null));
});
