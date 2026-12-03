import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pacedLoad, latencyHistogram } from "../src/operational-load.ts";
import {
  sourceIdentity,
  directoryHash,
  buildTarget,
  hostResources,
} from "../src/operational-build.ts";
import {
  initializeDogfood,
  collectDogfood,
  collectionEvidence,
  attemptCounts,
  harnessIdentity,
} from "../src/operational-collection.ts";
import { localClient, callLocal, readPage } from "../src/operational-client.ts";
import { dogfoodPolicy, dogfoodProtocol } from "../src/operational-protocol.ts";
import { operationalEvidence } from "../src/operational-schema.ts";
import {
  operationalScores,
  compareOperational,
} from "../src/operational-score.ts";
import { digest, git, repository } from "../src/files.ts";
import { qualityPolicy, updatePolicy } from "../src/quality-policy.ts";
import {
  checkOperationalGate,
  runOperationalCI,
} from "../src/operational-ci-run.ts";

function directory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "crap-collector-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

function commit(root: string) {
  git(root, "add", ".");
  git(root, "commit", "-m", "Synthetic test fixture");
}

function gitFixture(t: TestContext) {
  const root = directory(t);
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");

  return root;
}

test("open-loop collection keeps every offered request, queue delay, errors and deadlines", async () => {
  let active = 0,
    peak = 0;

  const rows = await pacedLoad(
    { attempts: 6, spacingMs: 5, concurrency: 2, timeoutMs: 500 },
    async (index) => {
      active++;
      peak = Math.max(peak, active);

      try {
        await sleep(20);

        if (index === 1) throw Error("Observed response failure");
      } finally {
        active--;
      }
    },
  );

  assert.equal(rows.length, 6);
  assert.ok(peak <= 2);
  assert.equal(rows[1].outcome, "error");
  assert.ok(rows[4].latencyMs > 20, "Latency includes the queue wait");
  assert.equal(
    latencyHistogram(rows).bins.reduce((sum, b) => sum + b.count, 0),
    6,
  );

  const missed = await pacedLoad(
    { attempts: 6, spacingMs: 1, concurrency: 1, timeoutMs: 20 },
    async () => new Promise<void>(() => undefined),
  );

  assert.equal(missed.length, 6);
  assert.ok(missed.every((r) => r.outcome === "incomplete"));
  assert.ok(missed.some((r) => r.startedMs === null));
});

test("policy initialization preserves unrelated settings and refuses to replace another workload", (t) => {
  const root = gitFixture(t),
    repo = repository(root);

  const before = qualityPolicy(repo);
  const result = initializeDogfood(repo);
  assert.deepEqual(result.settings.rules, before.settings.rules);
  assert.equal(initializeDogfood(repo).revision, result.revision);
  updatePolicy(repo, {
    revision: result.revision,
    settings: {
      ...result.settings,
      operational: { ...dogfoodPolicy, workload: "other" },
    },
    reason: "Synthetic other policy",
  });
  assert.throws(() => initializeDogfood(repo), /unrelated operational policy/);
  assert.match(harnessIdentity(), /^mcp-pinned-pages-v1:[a-f0-9]{64}$/);
});

test("build identities reject dirty source, wrong projects and symlinked artifacts", (t) => {
  const root = gitFixture(t);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "other" }));
  commit(root);
  assert.throws(() => buildTarget(root), /only runs crap-score-mcp/);
  const initial = sourceIdentity(root);
  writeFileSync(join(root, "new.ts"), "export const changed = 1;");
  assert.throws(() => sourceIdentity(root), /clean committed/);
  rmSync(join(root, "new.ts"));
  assert.deepEqual(sourceIdentity(root), initial);
  const artifacts = directory(t);
  mkdirSync(join(artifacts, "nested"));
  writeFileSync(join(artifacts, "nested/a"), "one");
  const hash = directoryHash(artifacts);
  writeFileSync(join(artifacts, "nested/a"), "two");
  assert.notEqual(directoryHash(artifacts), hash);
  symlinkSync(join(artifacts, "nested/a"), join(artifacts, "link"));
  assert.throws(() => directoryHash(artifacts), /symlink/);
  assert.ok(hostResources().resources.every((r) => r.value > 0));
});

function archivedTarget(t: TestContext) {
  const root = gitFixture(t);

  const archive = execFileSync("git", ["archive", "HEAD"], {
    maxBuffer: 64 * 1024 * 1024,
  });

  execFileSync("tar", ["-x", "-C", root], { input: archive });
  // Exercise the working implementation while committing an isolated target.
  cpSync(resolve("src"), join(root, "src"), { recursive: true });
  cpSync(
    resolve(".crap-operational-ci.json"),
    join(root, ".crap-operational-ci.json"),
  );
  writeFileSync(join(root, ".git/info/exclude"), "/node_modules\n");
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
  initializeDogfood(repository(root));
  commit(root);

  return root;
}

test("real collector builds a committed MCP, imports measured reports and retains failed startup evidence", async (t) => {
  const root = archivedTarget(t),
    repo = repository(root);

  const collected = await runOperationalCI(repo, "collect");
  assert.ok("snapshot" in collected, JSON.stringify(collected));
  const directory = join(collected.directory, "collection");

  const result = {
    directory,
    evidence: operationalEvidence.parse(
      JSON.parse(readFileSync(join(directory, "evidence.json"), "utf8")),
    ),
  };

  assert.equal(result.evidence.status, "completed");
  assert.equal(result.evidence.attempts.offered, 120);
  assert.equal(result.evidence.attempts.completed, 120);
  assert.equal(result.evidence.faults[0].status, "passed");
  assert.equal(result.evidence.durationSeconds, 10);
  assert.equal(
    digest(readFileSync(join(result.directory, "raw.json"))),
    result.evidence.artifactHash,
  );
  assert.equal(
    result.evidence.provenance?.sourceTreeHash,
    sourceIdentity(root).tree,
  );
  assert.ok(result.evidence.provenance?.appBuild?.startsWith("node/"));
  const session = await localClient(resolve("dist/server.js"), root);

  try {
    const imported = JSON.parse(
      await callLocal(session.client, "import_operational_evidence", {
        evidence: result.evidence,
      }),
    );

    const card = await callLocal(session.client, "get_operational_scorecard", {
      snapshot: imported.snapshot,
      format: "markdown",
    });

    assert.match(card, /scalability.*Unrated/);
    assert.match(card, /performance.*\/100/);
    assert.match(card, /privacy-reset/);
    await assert.rejects(() => callLocal(session.client, "unknown-tool", {}));
    await assert.rejects(() => readPage(session.client), /fixture contract/);
    await assert.rejects(
      () => readPage(session.client, "a".repeat(64)),
      /snapshot/,
    );

    const compared = JSON.parse(
      await callLocal(session.client, "review_operational_changes", {
        before: imported.snapshot,
        after: imported.snapshot,
        format: "data",
      }),
    );

    assert.equal(compared.comparison.comparable, true);
    const gate = checkOperationalGate(repo, imported.snapshot);

    const cli = spawnSync(
      process.execPath,
      [resolve("dist/operational-ci.js"), "check", imported.snapshot],
      { cwd: root, encoding: "utf8" },
    );

    assert.equal(cli.status, gate.passed ? 0 : 1, cli.stderr);
    const decision = JSON.parse(cli.stdout);
    assert.equal(decision.snapshot, imported.snapshot);
    assert.ok(
      readFileSync(join(decision.directory, "report.md"), "utf8").includes(
        "Operational health",
      ),
    );
    writeFileSync(join(root, "dist/server.js"), "// Different build\n", {
      flag: "a",
    });
    assert.ok(
      checkOperationalGate(repo, imported.snapshot).failures.includes(
        "Built artifact differs from evidence",
      ),
    );
    writeFileSync(join(root, "uncommitted.txt"), "dirty");
    const dirty = await runOperationalCI(repo, "check", imported.snapshot);
    assert.equal(dirty.passed, false);
    assert.ok(
      readFileSync(join(dirty.directory, "error.json"), "utf8").includes(
        "clean committed",
      ),
    );
    rmSync(join(root, "uncommitted.txt"));
    assert.equal(
      compareOperational(result.evidence, {
        ...result.evidence,
        harnessVersion: "other",
      }).comparable,
      false,
    );
  } finally {
    await session.client.close();
  }

  const raw = JSON.parse(
    readFileSync(join(result.directory, "raw.json"), "utf8"),
  );

  assert.equal(attemptCounts(raw.result).completed, 120);

  const changed = collectionEvidence(
    repo,
    raw.target,
    raw.result,
    result.evidence.artifactHash,
    false,
  );

  assert.equal(changed.status, "failed");
  assert.ok(
    operationalScores(dogfoodPolicy, changed).every(
      (axis) => axis.score === null,
    ),
  );

  const incomplete = collectionEvidence(
    repo,
    raw.target,
    { ...raw.result, windowOverrun: true },
    result.evidence.artifactHash,
    true,
  );

  assert.equal(incomplete.status, "incomplete");
  assert.ok(
    operationalScores(dogfoodPolicy, incomplete).every(
      (axis) => axis.score === null,
    ),
  );
  writeFileSync(
    join(root, "src/server.ts"),
    'throw Error("Synthetic startup failure");\nexport {};\n',
  );
  commit(root);
  const failed = await collectDogfood(repo, root);
  assert.equal(failed.evidence.status, "failed");
  assert.equal(failed.evidence.attempts.offered, 0);
  assert.equal(failed.evidence.faults[0].status, "unmeasured");
  assert.equal(failed.evidence.gates["accepted-data"], "unmeasured");
  assert.deepEqual(failed.evidence.metrics, []);
  assert.ok(
    operationalScores(dogfoodPolicy, failed.evidence).every(
      (axis) => axis.score === null,
    ),
  );
  assert.notEqual(failed.directory, result.directory);
  assert.equal(
    digest(readFileSync(join(result.directory, "raw.json"))),
    result.evidence.artifactHash,
  );
  assert.equal(dogfoodProtocol.concurrency, 4);
});
