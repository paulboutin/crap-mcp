import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/service.ts";
import { git, repository } from "../src/files.ts";
import { oxBatch, lintMetrics } from "../src/pattern-oxlint.ts";
import { PatternSink } from "../src/pattern-evidence.ts";
import { qualityPolicy, targets, updatePolicy } from "../src/quality-policy.ts";

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "crap-comment-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  const config = join(root, "lint.json");
  writeFileSync(
    config,
    JSON.stringify({
      jsPlugins: [
        {
          name: "crap",
          specifier: fileURLToPath(
            new URL("../tools/oxlint/crap/index.ts", import.meta.url),
          ),
        },
      ],
      rules: {
        "crap/no-comments": "error",
        "crap/no-unchecked-type-assertion": "error",
        "crap/no-ambient-scheduling": "error",
      },
    }),
  );
  const repo = repository(root);

  return {
    repo,
    run(source: string, name = "entry.ts") {
      writeFileSync(join(root, name), source);

      return oxBatch(repo, config, [name], false).diagnostics.filter((item) =>
        item.code?.startsWith("crap("),
      );
    },
  };
}

test("MCP clients receive repair and verification instructions without loading a skill", async (t) => {
  const { repo } = fixture(t);
  const server = createServer(repo);
  const client = new Client({ name: "repair-guidance-test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(left);
  await client.connect(right);
  const instructions = client.getInstructions() ?? "";
  assert.match(instructions, /fails before.*passes after/);
  assert.match(instructions, /AGENTS\.md/);
  assert.match(instructions, /not.*repair.*next agent/);
  assert.match(instructions, /cannot prove/);
});

test("ordinary comments fail while narrow legal and functional directives survive", (t) => {
  const { run } = fixture(t);

  const prohibited = [
    "// Workaround: wait until React catches up",
    "/* TODO: next agent must fix the ordering */",
    "/** Returns the current value. */",
    "// SAFETY: we know this value is a number",
    "// @ts-ignore",
    "// @ts-nocheck",
    "// prettier-ignore because this is a workaround",
    "// Mentioning Copyright here is not a license notice",
    "// sourceMappingURL=not-a-directive",
    '// <reference types="node" />',
  ];

  for (const comment of prohibited) {
    const hits = run(comment + "\nexport const value = 1;\n");
    assert.equal(hits.length, 1, comment);
    assert.equal(hits[0].labels[0].span.line, 1);
    assert.match(hits[0].message, /regression test/);
    assert.match(hits[0].message, /AGENTS\.md/);
  }

  const allowed = [
    "// SPDX-License-Identifier: MIT",
    "/* Copyright 2026 Example contributors */",
    "/** @license MIT */",
    "// prettier-ignore",
    "// @ts-check",
    '/// <reference types="node" />',
    "// @jsxImportSource react",
    "// @jsxRuntime automatic",
    "//# sourceMappingURL=entry.js.map",
    "/*#__PURE__*/",
  ];

  for (const comment of allowed)
    assert.deepEqual(run(comment + "\nexport const value = 1;\n"), [], comment);

  assert.deepEqual(
    run('#!/usr/bin/env node\nexport const text = "// TODO workaround";\n'),
    [],
  );
  assert.equal(
    run(
      "export const view = <div>{/* explain workaround */}</div>;",
      "entry.tsx",
    )[0].code,
    "crap(no-comments)",
  );
});

test("deleting a justification leaves the prohibited operation failing", (t) => {
  const { run } = fixture(t);

  const before = run(
    "// workaround: defer until ready\nsetTimeout(render, 0);",
  );

  const after = run("setTimeout(render, 0);");
  assert.deepEqual(before.map((d) => d.code).sort(), [
    "crap(no-ambient-scheduling)",
    "crap(no-comments)",
  ]);
  assert.deepEqual(
    after.map((d) => d.code),
    ["crap(no-ambient-scheduling)"],
  );
  assert.match(after[0].message, /completion event/);
  assert.deepEqual(
    run("export function ready(render: () => void) { render(); }"),
    [],
  );
  assert.equal(
    run("// SAFETY: validated elsewhere\nexport const count = input as number;")
      .length,
    2,
  );
  assert.equal(
    run("export const count = input as number;")[0].code,
    "crap(no-unchecked-type-assertion)",
  );
  assert.equal(
    run("export const count = <number>input;")[0].code,
    "crap(no-unchecked-type-assertion)",
  );
  assert.deepEqual(run("export const count = 1 as const;"), []);
  assert.deepEqual(run("export const count = 1 satisfies number;"), []);
});

test("scheduling checks recognize globals and respect local ownership", (t) => {
  const { run } = fixture(t);

  for (const call of [
    "setTimeout(render, 0)",
    "setInterval(render, 100)",
    "requestAnimationFrame(render)",
    "requestIdleCallback(render)",
    "window.setTimeout(render, 0)",
    "globalThis['setTimeout'](render, 0)",
    "self.requestAnimationFrame?.(render)",
    "global.setInterval(render, 10)",
  ])
    assert.equal(run(call)[0]?.code, "crap(no-ambient-scheduling)", call);

  for (const source of [
    "export function update(setTimeout: () => void) { setTimeout(); }",
    "export function update(window: { setTimeout(): void }) { window.setTimeout(); }",
    "import { setTimeout } from './scheduler'; setTimeout();",
    "scheduler.setTimeout(render, 0);",
    "export const example = 'setTimeout(render, 0)';",
  ])
    assert.deepEqual(run(source), [], source);
});

test("default policy, opt-in scheduling and report guidance use the real lint runner", (t) => {
  const { repo } = fixture(t);
  writeFileSync(
    join(repo.root, "entry.ts"),
    "// workaround\nsetTimeout(render, 0);",
  );
  const initial = qualityPolicy(repo);
  assert.ok(initial.settings.rules.includes("crap/no-comments"));
  assert.ok(
    initial.settings.rules.includes("crap/no-unchecked-type-assertion"),
  );
  assert.ok(!initial.settings.rules.includes("crap/no-ambient-scheduling"));
  assert.ok(initial.catalog.includes("crap/no-ambient-scheduling"));
  assert.throws(
    () =>
      targets.parse({
        ...initial.settings,
        rules: [
          ...initial.settings.rules,
          "anti-slop/require-safety-comment-for-type-assertion",
        ],
      }),
    /conflicts/,
  );
  const sink = new PatternSink(repo, "input", "policy");
  const first = lintMetrics(repo, initial.settings, sink);
  assert.equal(first.error, null);
  assert.equal(first.violations, 1);
  assert.match(sink.data.findings[0].action, /deleting the comment alone/);

  const settings = updatePolicy(repo, {
    revision: initial.revision,
    settings: {
      ...initial.settings,
      rules: [...initial.settings.rules, "crap/no-ambient-scheduling"],
    },
    reason: "The project requires lifecycle-based coordination",
  });

  const enabled = lintMetrics(
    repo,
    settings.settings,
    new PatternSink(repo, "input", "policy"),
  );

  assert.equal(enabled.error, null);
  assert.equal(enabled.violations, 2);

  const legacy = updatePolicy(repo, {
    revision: settings.revision,
    settings: {
      ...settings.settings,
      rules: ["anti-slop/require-safety-comment-for-type-assertion"],
    },
    reason: "Retain an existing explicit comment policy",
  });

  assert.deepEqual(qualityPolicy(repo).settings.rules, legacy.settings.rules);

  const unchanged = lintMetrics(
    repo,
    legacy.settings,
    new PatternSink(repo, "input", "policy"),
  );

  assert.equal(unchanged.error, null);
  assert.equal(unchanged.violations, 0);
});
