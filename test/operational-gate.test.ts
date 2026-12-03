import assert from "node:assert/strict";
import { test } from "node:test";
import { workloadPolicy, workloadEvidence } from "./operational-fixtures.ts";
import { operationalScores } from "../src/operational-score.ts";
import type { OperationalReport } from "../src/operational-store.ts";
import {
  evaluateOperationalGate,
  operationalGateConfig,
} from "../src/operational-gate.ts";

const expected = {
  commit: "a".repeat(40),
  tree: "e".repeat(64),
  artifact: "f".repeat(64),
};

function evidence() {
  const e = workloadEvidence();
  e.provenance = {
    suite: "unit",
    appBuild: "node/" + expected.artifact,
    sourceTreeHash: expected.tree,
    routingHash: "b".repeat(64),
    stage: "worktree",
  };

  return e;
}

function report(e = evidence()): OperationalReport {
  const policy = workloadPolicy();

  return {
    snapshot: "c".repeat(64),
    repository: e.repository,
    workload: e.workload,
    policyHash: e.policyHash,
    policy,
    evidence: e,
    evaluatedAt: new Date().toISOString(),
    problems: [],
    sourceMatchesHead: true,
    integration: "candidate source; integration rerun required",
    axes: operationalScores(policy, e),
    note: "Synthetic fixture",
  };
}

function config() {
  return operationalGateConfig.parse({
    version: 1,
    workload: "catalog-read-v1",
    axes: [
      { axis: "performance", minimumScore: 100 },
      { axis: "reliability", minimumScore: 100 },
    ],
    allowUnmeasuredGates: [],
    regressions: [],
  });
}

test("operational gate requires explicit valid scope and exemptions never certify qualification", () => {
  const e = evidence(),
    c = config();

  assert.equal(evaluateOperationalGate(report(e), c, expected).passed, true);
  e.gates["privacy-reset"] = "unmeasured";
  assert.equal(evaluateOperationalGate(report(e), c, expected).passed, false);
  c.allowUnmeasuredGates = [
    {
      gate: "privacy-reset",
      reason: "This synthetic workload does not measure privacy reset.",
    },
  ];
  const scoped = evaluateOperationalGate(report(e), c, expected);
  assert.equal(scoped.passed, true);
  assert.equal(scoped.qualification[1].state, "unmeasured");
  e.gates["privacy-reset"] = "failed";
  assert.equal(evaluateOperationalGate(report(e), c, expected).passed, false);

  for (const change of [
    { axes: [] },
    { axes: [c.axes[0], c.axes[0]] },
    { unknown: true },
    { allowUnmeasuredGates: [{ gate: "privacy-reset", reason: "" }] },
    { regressions: [{ metric: "latency", absolute: -1, percent: 10 }] },
  ])
    assert.equal(
      operationalGateConfig.safeParse({ ...c, ...change }).success,
      false,
    );
});

test("gate rejects stale, incomplete, missing, failed, wrong-source and wrong-build evidence", () => {
  const base = evidence();

  const cases = [
    { sourceCommit: "b".repeat(40) },
    { provenance: undefined },
    { provenance: { ...base.provenance!, sourceTreeHash: "0".repeat(64) } },
    { provenance: { ...base.provenance!, appBuild: "node/" + "0".repeat(64) } },
    { status: "failed" as const },
    { telemetryComplete: false },
    { coordinatedOmissionCorrected: false },
    { endedAt: new Date(Date.now() - 2 * 86400000).toISOString() },
    { metrics: [] },
    { faults: [] },
    { faults: [{ ...base.faults[0], status: "unmeasured" as const }] },
    { faults: [{ ...base.faults[0], lostAccepted: 1 }] },
    { attempts: { ...base.attempts, incomplete: 1 } },
    { workload: "another workload" },
  ];

  for (const change of cases)
    assert.equal(
      evaluateOperationalGate(
        report({ ...base, ...change }),
        config(),
        expected,
      ).passed,
      false,
      JSON.stringify(change),
    );
  const missing = report();
  missing.evidence = null;
  assert.equal(
    evaluateOperationalGate(missing, config(), expected).passed,
    false,
  );
  const changedPolicy = report();
  changedPolicy.problems = ["Current policy differs from evidence policy"];
  assert.equal(
    evaluateOperationalGate(changedPolicy, config(), expected).passed,
    false,
  );
  const unconfigured = report();
  unconfigured.axes = [];
  assert.equal(
    evaluateOperationalGate(unconfigured, config(), expected).passed,
    false,
  );
});

function latency(value: number) {
  const e = evidence();
  e.metrics[1].observation = {
    kind: "histogram",
    samples: 2000000,
    bins: [{ upper: value, count: 2000000 }],
  };

  return report(e);
}

test("mandatory budgets block low scores, and raw regressions remain visible at 100", () => {
  const c = config();
  assert.equal(
    evaluateOperationalGate(latency(200), c, expected).passed,
    false,
  );
  c.axes[0].minimumScore = 0;
  assert.equal(
    evaluateOperationalGate(latency(200), c, expected).passed,
    false,
    "Mandatory target cannot be bypassed by minimumScore",
  );
  c.regressions = [{ metric: "latency", absolute: 5, percent: 20 }];
  assert.equal(latency(80).axes[1].score, 100);
  assert.equal(latency(20).axes[1].score, 100);
  assert.equal(
    evaluateOperationalGate(latency(80), c, expected, latency(20)).passed,
    false,
  );
  assert.equal(
    evaluateOperationalGate(latency(24), c, expected, latency(20)).passed,
    true,
  );
  assert.equal(
    evaluateOperationalGate(latency(10), c, expected, latency(20)).passed,
    true,
  );
  assert.equal(evaluateOperationalGate(latency(24), c, expected).passed, false);
  c.regressions[0].absolute = 0;
  assert.equal(
    evaluateOperationalGate(latency(1), c, expected, latency(0)).passed,
    false,
  );
  c.regressions[0].metric = "unknown";
  assert.equal(
    evaluateOperationalGate(latency(24), c, expected, latency(20)).passed,
    false,
  );
});

test("regression gating refuses incompatible and stale baselines and respects higher-is-better units", () => {
  const c = config();
  c.regressions = [{ metric: "latency", absolute: 5, percent: 20 }];
  const before = evidence();
  before.harnessVersion = "different";
  assert.match(
    evaluateOperationalGate(
      report(),
      c,
      expected,
      report(before),
    ).failures.join(),
    /Incompatible baseline/,
  );
  before.harnessVersion = evidence().harnessVersion;
  before.endedAt = new Date(Date.now() - 2 * 86400000).toISOString();
  assert.match(
    evaluateOperationalGate(
      report(),
      c,
      expected,
      report(before),
    ).failures.join(),
    /no eligible comparison/,
  );
  c.regressions = [{ metric: "capacity", absolute: 0.1, percent: 0 }];
  const lower = evidence();
  lower.metrics[0].observation = { kind: "scalar", samples: 60, value: 1.2 };
  assert.equal(
    evaluateOperationalGate(report(lower), c, expected, report()).passed,
    false,
  );
  assert.equal(
    evaluateOperationalGate(report(), c, expected, report(lower)).passed,
    true,
  );
});
