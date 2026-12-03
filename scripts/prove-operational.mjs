import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git, repository } from "../dist/files.js";
import {
  initializeDogfood,
  collectDogfood,
  reportingServer,
} from "../dist/operational-collection.js";
import { localClient, callLocal } from "../dist/operational-client.js";
import { runOperationalCI } from "../dist/operational-ci-run.js";

const root = mkdtempSync(join(tmpdir(), "crap-operational-proof-"));

console.log("Disposable proof checkout: " + root);

const archive = execFileSync("git", ["archive", "HEAD"], {
  maxBuffer: 64 * 1024 * 1024,
});

execFileSync("tar", ["-x", "-C", root], { input: archive });

cpSync(resolve("src"), join(root, "src"), { recursive: true });

const gateConfig = JSON.parse(
  readFileSync(resolve(".crap-operational-ci.json"), "utf8"),
);

gateConfig.regressions = [{ metric: "page-p95", absolute: 5, percent: 0 }];

writeFileSync(
  join(root, ".crap-operational-ci.json"),
  JSON.stringify(gateConfig, null, 2) + "\n",
);

git(root, "init", "-b", "main");

git(root, "config", "user.name", "CRAP synthetic proof");

git(root, "config", "user.email", "proof@example.invalid");

writeFileSync(join(root, ".git/info/exclude"), "/node_modules\n");

symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");

const repo = repository(root);

initializeDogfood(repo);

const service = readFileSync(join(root, "src/service.ts"), "utf8");
const scan = readFileSync(join(root, "src/scan.ts"), "utf8");

function replaceOnce(source, needle, replacement) {
  assert.equal(
    source.split(needle).length,
    2,
    "Synthetic mutation must match exactly once",
  );

  return source.replace(needle, replacement);
}

function mutate(name, delay, corrupt) {
  const delayed = delay
    ? replaceOnce(
        service,
        "base(ref?: string, id?: string) {",
        `base(ref?: string, id?: string) {\n    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delay});`,
      )
    : service;

  const retention = corrupt
    ? replaceOnce(
        scan,
        "linkSync(temporary, path);",
        "writeJson(path, current); // Synthetic overwrite regression",
      )
    : scan;

  writeFileSync(join(root, "src/service.ts"), delayed);
  writeFileSync(join(root, "src/scan.ts"), retention);
  git(root, "add", ".");
  git(root, "commit", "-m", "Synthetic negative control: " + name);
}

async function measure(name, delay, corrupt, baseline) {
  mutate(name, delay, corrupt);
  const result = await collectDogfood(repo, root);
  const session = await localClient(reportingServer, root);

  try {
    const imported = JSON.parse(
      await callLocal(session.client, "import_operational_evidence", {
        evidence: result.evidence,
      }),
    );

    const args = { snapshot: imported.snapshot };

    const report = JSON.parse(
      await callLocal(session.client, "get_operational_scorecard", {
        ...args,
        format: "data",
      }),
    );

    const card = await callLocal(session.client, "get_operational_scorecard", {
      ...args,
      format: "markdown",
    });

    writeFileSync(join(result.directory, "report.md"), card, { flag: "wx" });
    console.log(name + ": " + imported.snapshot);

    const gate = await runOperationalCI(
      repo,
      "check",
      imported.snapshot,
      baseline ?? imported.snapshot,
    );

    return {
      name,
      directory: result.directory,
      snapshot: imported.snapshot,
      report,
      gate,
    };
  } finally {
    await session.client.close();
  }
}

const healthy = await measure("healthy", 0, false);

const slower = await measure(
  "12ms blocking delay",
  12,
  false,
  healthy.snapshot,
);

const overloaded = await measure(
  "30ms blocking delay",
  30,
  false,
  healthy.snapshot,
);

const retention = await measure(
  "snapshot overwrite",
  0,
  true,
  healthy.snapshot,
);

const session = await localClient(reportingServer, root);
const comparisons = [];

try {
  for (const after of [slower, overloaded, retention]) {
    const args = { before: healthy.snapshot, after: after.snapshot };

    const report = JSON.parse(
      await callLocal(session.client, "review_operational_changes", {
        ...args,
        format: "data",
      }),
    );

    const card = await callLocal(session.client, "review_operational_changes", {
      ...args,
      format: "markdown",
    });

    writeFileSync(join(after.directory, "comparison.md"), card, { flag: "wx" });
    comparisons.push(report);
  }
} finally {
  await session.client.close();
}

// Retain every observation before asserting: a noisy or failed experiment is not a passing proof.
writeFileSync(
  join(repo.local, "negative-controls.json"),
  JSON.stringify(
    { healthy, slower, overloaded, retention, comparisons },
    null,
    2,
  ) + "\n",
  { flag: "wx" },
);

assert.equal(healthy.report.evidence.gates["accepted-data"], "passed");

assert.equal(healthy.gate.passed, true, JSON.stringify(healthy.gate));

assert.equal(slower.gate.passed, false);

assert.ok(
  slower.gate.failures.some((reason) =>
    reason.startsWith("page-p95: worsening"),
  ),
);

assert.equal(overloaded.gate.passed, false);

assert.equal(retention.gate.passed, false);

assert.ok(
  retention.gate.failures.some((reason) => reason.includes("accepted-data")),
);

assert.ok(comparisons.every((r) => r.comparison.comparable));

assert.ok(
  comparisons[0].comparison.metrics.find((m) => m.id === "page-p95").change > 0,
  "Mild slowdown must remain visible in raw measurements",
);

if (overloaded.report.evidence.status === "incomplete") {
  assert.equal(overloaded.report.axes[1].score, null);
  assert.equal(overloaded.report.evidence.gates.slo, "failed");
  assert.ok(overloaded.report.evidence.attempts.incomplete > 0);
} else {
  assert.equal(overloaded.report.evidence.status, "completed");
  assert.ok(
    overloaded.report.axes[1].score !== null &&
      overloaded.report.axes[1].score < healthy.report.axes[1].score,
    "Severe slowdown must reduce the score or remain explicitly incomplete",
  );
}

assert.equal(retention.report.evidence.gates["accepted-data"], "failed");

assert.equal(retention.report.axes[1].qualification.state, "blocked");

assert.ok(
  retention.report.axes[1].score !== null,
  "Integrity failure must remain distinct from measured latency",
);

assert.ok(
  [healthy, slower, retention].every(
    (r) => r.report.evidence.attempts.completed === 120,
  ),
);

const attempts = overloaded.report.evidence.attempts;

assert.equal(attempts.offered, 120);

assert.equal(
  attempts.completed +
    attempts.errors +
    attempts.cancelled +
    attempts.incomplete,
  120,
);

console.log(
  "PASS: raw slowdown, overload and retention failure detected; artifacts: " +
    repo.local,
);
