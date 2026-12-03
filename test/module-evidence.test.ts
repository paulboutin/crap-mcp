import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { eligible, git, repository } from "../src/files.ts";
import { fingerprint, receipt } from "../src/coverage.ts";
import { languageFor } from "../src/languages.ts";
import { parse } from "../src/syntax.ts";
import {
  qualityPolicy,
  setLanguage,
  updatePolicy,
} from "../src/quality-policy.ts";
import { projectCheck } from "../src/project-check.ts";
import { matchingCheck } from "../src/check-evidence.ts";
import { scan, saved } from "../src/scan.ts";
import { createServer } from "../src/service.ts";

function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "crap-modules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  writeFileSync(join(root, ".gitignore"), "coverage/\n");

  return root;
}

async function markdown(root: string, baseline: string) {
  const server = createServer(repository(root));
  const client = new Client({ name: "native-evidence", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);

  try {
    const result = await client.callTool({
      name: "review_changes",
      arguments: { snapshot: baseline, format: "markdown" },
    });

    assert.equal(result.isError, undefined);

    return z.object({ text: z.string() }).parse(result.content[0]).text;
  } finally {
    await client.close();
  }
}

test("JavaScript pack parses modules and accepts real Node LCOV only when enabled", async (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "coverage"));
  mkdirSync(join(root, "test"));
  writeFileSync(
    join(root, "unit.mjs"),
    "export function choose(x) {\n  if (x) return 1;\n\n  return 0;\n}\n",
  );
  writeFileSync(
    join(root, "unit.cjs"),
    "module.exports = function choose(x) {\n  if (x) return 1;\n\n  return 0;\n};\n",
  );
  writeFileSync(
    join(root, "test/guard.mjs"),
    `import assert from 'node:assert/strict';
import { choose } from '../unit.mjs';
import common from '../unit.cjs';

for (const fn of [choose, common]) {
  assert.equal(fn(true), 1);
  assert.equal(fn(false), 0);
}
`,
  );

  const coverageArgs = [
    "--experimental-test-coverage",
    "--test-coverage-include=**/unit.*",
    "--test-reporter=lcov",
    "--test-reporter-destination=coverage/lcov.info",
    "--test",
    "test/guard.mjs",
  ];

  writeFileSync(
    join(root, "test/run.cjs"),
    `
delete process.env.NODE_TEST_CONTEXT;

const result = require("node:child_process").spawnSync(process.execPath, ${JSON.stringify(coverageArgs)}, { stdio: "inherit" });

process.exitCode = result.status ?? 1;
`,
  );
  const command = [process.execPath, "test/run.cjs"];
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      suite: "module-guards",
      command,
      checks: [[process.execPath, "test/guard.mjs"]],
      exclude: ["test/"],
    }),
  );
  let repo = repository(root);
  assert.equal(languageFor("unit.mjs")?.id, "javascript");
  assert.equal(languageFor("unit.cjs")?.id, "javascript");
  assert.equal(eligible(repo, "unit.mjs"), false);
  const disabledBaseline = await scan(repo, { done: 0, total: 0 }, new Map());
  const disabled = await projectCheck(repo, "pack disabled");
  assert.equal(disabled.metrics, null);
  assert.match(disabled.error!, /no executable lines/);
  assert.equal(receipt(repo), undefined);
  const disabledCard = await markdown(root, disabledBaseline.id);
  assert.match(disabledCard, /Unverified/);
  assert.match(disabledCard, /test\/guard.mjs.*✅ Passed/);
  assert.match(disabledCard, /Report has no executable lines/);
  await setLanguage(repo, {
    project: "fixture",
    language: "javascript",
    enabled: true,
    revision: qualityPolicy(repo).revision,
  });
  repo = repository(root);
  assert.equal(eligible(repo, "unit.mjs"), true);
  assert.equal(eligible(repo, "unit.cjs"), true);
  assert.equal(
    parse("unit.js", "function plain(){ return 1; }")[0].complexity,
    1,
  );
  assert.equal(
    parse("unit.jsx", "function View(){ return <span>Hi</span>; }")[0]
      .complexity,
    1,
  );
  const result = await projectCheck(repo, "both module formats exercised");
  assert.equal(result.tests, "passed", result.error ?? "");
  assert.equal(result.outcome, "passed", JSON.stringify(result));
  assert.equal(result.metrics?.measured, 2);
  const snapshot = saved(repo, result.metrics!.snapshot)!;
  assert.deepEqual(
    snapshot.rows.map((row) => row.coverage.percent),
    [100, 100],
  );
  assert.deepEqual(
    snapshot.rows.map((row) => row.score),
    [2, 2],
  );
  assert.deepEqual(Object.keys(receipt(repo)!.files).sort(), [
    "unit.cjs",
    "unit.mjs",
  ]);
  assert.equal(matchingCheck(repo, snapshot, [result])?.at, result.at);
  assert.equal(matchingCheck(repo, snapshot, [result], true)?.at, result.at);
  const legacy = { ...result, evidenceVersion: undefined, evidence: undefined };
  assert.equal(matchingCheck(repo, snapshot, [legacy])?.at, result.at);
  assert.deepEqual(
    matchingCheck(repo, snapshot, [
      { ...legacy, tools: [{ name: "old guard", status: 0, error: null }] },
    ])?.tools,
    [],
  );
  assert.equal(
    matchingCheck(repo, { ...snapshot, run: "different" }, [legacy]),
    undefined,
  );
  assert.equal(
    matchingCheck(repo, { ...snapshot, input: "different" }, [legacy]),
    undefined,
  );
  assert.equal(
    matchingCheck(repo, { ...snapshot, policy: "different" }, [legacy]),
    undefined,
  );
});

test("native-only cards retain scoped passes and refuse stale, wrong-suite, changed-policy or unfinished evidence", async (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, "main.ts"),
    "export function value(){ return 1; }\n",
  );
  writeFileSync(join(root, "plan.tf"), "# fixture input\n");

  const config = {
    suite: "plan-guard",
    checks: [[process.execPath, "-e", "process.exit(0)"]],
  };

  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  const repo = repository(root);
  const baseline = await scan(repo, { done: 0, total: 0 }, new Map());
  writeFileSync(
    join(root, "main.ts"),
    "export function value(){ return 2; }\n",
  );
  const result = await projectCheck(repo, "scoped guard only");
  const snapshot = await scan(repo, { done: 0, total: 0 }, new Map());
  assert.equal(result.tests, "unconfigured");
  assert.equal(result.metrics, null);
  assert.equal(result.run, null);
  assert.equal(result.outcome, "incomplete");
  assert.ok(result.evidence);
  const card = await markdown(root, baseline.id);
  assert.match(card, /Unrated.*Session health/);
  assert.match(card, /\*\*0\/1\*\*.*Unconfigured/);
  assert.match(card, /### Native checks/);
  assert.match(card, /process.exit\(0\).*✅ Passed/);
  assert.match(card, /Suite ` plan-guard `/);
  assert.match(card, /only the listed commands/);

  for (const altered of [
    { ...result, suite: "other-suite" },
    { ...result, policy: "other-policy" },
    { ...result, completedAt: undefined },
    { ...result, phase: "tests" },
    { ...result, evidence: undefined },
  ])
    assert.equal(matchingCheck(repo, snapshot, [altered]), undefined);
  assert.equal(matchingCheck(repo, snapshot, [result], true), undefined);
  const input = fingerprint(repo);
  writeFileSync(
    join(root, "plan.tf"),
    "# changed outside the parser language set\n",
  );
  assert.equal(fingerprint(repo), input);
  assert.equal(matchingCheck(repo, snapshot, [result]), undefined);
  assert.doesNotMatch(await markdown(root, baseline.id), /### Native checks/);
  writeFileSync(join(root, "plan.tf"), "# fixture input\n");
  writeFileSync(
    join(root, "main.ts"),
    "export function value(){ return 3; }\n",
  );
  assert.equal(matchingCheck(repo, snapshot, [result]), undefined);
  writeFileSync(
    join(root, "main.ts"),
    "export function value(){ return 2; }\n",
  );
  const current = qualityPolicy(repo);
  updatePolicy(repo, {
    revision: current.revision,
    settings: { ...current.settings, minCoverage: 70 },
  });
  assert.equal(matchingCheck(repo, snapshot, [result]), undefined);
  config.checks = [[process.execPath, "-e", "process.exit(7)"]];
  writeFileSync(join(root, ".crap.json"), JSON.stringify(config));
  const failed = await projectCheck(repository(root), "guard failed");
  assert.equal(failed.outcome, "failed");
  const failedCard = await markdown(root, baseline.id);
  assert.match(failedCard, /process.exit\(7\).*❌ Failed/);
  assert.match(failedCard, /Unrated/);
});

test("a check that changes a non-parser input cannot bind its earlier native pass", async (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, "main.ts"),
    "export function value(){ return 1; }\n",
  );
  writeFileSync(join(root, "plan.tf"), "# before\n");
  writeFileSync(
    join(root, ".crap.json"),
    JSON.stringify({
      checks: [
        [
          process.execPath,
          "-e",
          "require('fs').writeFileSync('plan.tf', '# after')",
        ],
      ],
    }),
  );
  const repo = repository(root);
  const result = await projectCheck(repo, "input mutation");
  assert.equal(result.tools[0].status, 0);
  assert.equal(result.evidence, undefined);
  assert.match(result.error!, /Inputs or settings changed/);
  const snapshot = await scan(repo, { done: 0, total: 0 }, new Map());
  assert.equal(matchingCheck(repo, snapshot, [result]), undefined);
});
