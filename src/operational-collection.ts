import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { digest, type Repo } from "./files.ts";
import { qualityPolicy, updatePolicy } from "./quality-policy.ts";
import { operationalEvidence } from "./operational-schema.ts";
import {
  operationalPolicyHash,
  operationalRepository,
} from "./operational-store.ts";
import {
  dogfoodPolicy,
  dogfoodProtocol,
  fixtureSources,
} from "./operational-protocol.ts";
import {
  buildTarget,
  targetArtifact,
  sourceIdentity,
  hostResources,
} from "./operational-build.ts";
import { probe, type ProbeResult } from "./operational-probe.ts";
import { latencyHistogram } from "./operational-load.ts";

export function initializeDogfood(repo: Repo) {
  const current = qualityPolicy(repo);

  if (current.settings.operational) {
    if (
      operationalPolicyHash(current.settings.operational) !==
      operationalPolicyHash(dogfoodPolicy)
    )
      throw Error(
        "An unrelated operational policy is configured; use a separate reporting checkout",
      );

    return current;
  }

  return updatePolicy(repo, {
    revision: current.revision,
    settings: { ...current.settings, operational: dogfoodPolicy },
    reason:
      "Initialize bounded local MCP experiment; thresholds are provisional engineering targets, not production standards",
  });
}

export function harnessIdentity() {
  const modules = [
    "build",
    "client",
    "collection",
    "load",
    "probe",
    "protocol",
  ];

  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";

  return (
    dogfoodProtocol.version +
    ":" +
    digest(
      JSON.stringify(
        modules.map((name) =>
          digest(
            readFileSync(
              new URL(`./operational-${name}.${extension}`, import.meta.url),
            ),
          ),
        ),
      ),
    )
  );
}

function failedProbe(startedAt: string): ProbeResult {
  return {
    startedAt,
    endedAt: new Date(
      Math.max(Date.now(), Date.parse(startedAt) + 1),
    ).toISOString(),
    rows: [],
    recoveryMs: null,
    restartPassed: false,
    restartAttempted: false,
    peakRssBytes: null,
    rssSamples: 0,
    windowOverrun: true,
    fixtureIntact: null,
  };
}

async function measuredProbe(server: string) {
  const startedAt = new Date().toISOString();

  try {
    return await probe(server);
  } catch {
    return failedProbe(startedAt);
  }
}

export function collectionMetrics(result: ProbeResult) {
  const metrics = [];

  if (result.rows.length) {
    const observation = latencyHistogram(result.rows);

    for (const id of ["page-p95", "page-p99"])
      metrics.push({
        id,
        unit: "ms" as const,
        population: "all-attempts" as const,
        observation,
      });
  }

  if (result.recoveryMs !== null)
    metrics.push({
      id: "restart-ms",
      unit: "ms" as const,
      population: "fault-trials" as const,
      observation: {
        kind: "scalar" as const,
        value: result.recoveryMs,
        samples: 1,
      },
    });

  return metrics;
}

export function attemptCounts(result: ProbeResult) {
  return {
    offered: result.rows.length,
    accepted: result.rows.filter((r) => r.startedMs !== null).length,
    completed: result.rows.filter((r) => r.outcome === "completed").length,
    errors: result.rows.filter((r) => r.outcome === "error").length,
    cancelled: 0,
    incomplete: result.rows.filter((r) => r.outcome === "incomplete").length,
  };
}

function retentionGate(result: ProbeResult) {
  if (result.fixtureIntact === false) return "failed";

  if (!result.restartAttempted || result.fixtureIntact === null)
    return "unmeasured";

  return result.restartPassed ? "passed" : "failed";
}

function collectionGates(result: ProbeResult, passed: boolean) {
  return {
    slo: result.rows.length ? (passed ? "passed" : "failed") : "unmeasured",
    "accepted-data": retentionGate(result),
    "external-effects": "unmeasured",
    "privacy-reset": "unmeasured",
  };
}

function collectionState(result: ProbeResult, unchanged: boolean) {
  const attempts = attemptCounts(result);
  const complete = !result.windowOverrun && attempts.incomplete === 0;

  const valid =
    unchanged &&
    result.fixtureIntact === true &&
    attempts.offered === dogfoodProtocol.attempts;

  return {
    status: valid ? (complete ? "completed" : "incomplete") : "failed",
    telemetryComplete: valid && !result.windowOverrun,
    attempts,
    gates: collectionGates(result, complete && attempts.errors === 0 && valid),
  };
}

function recoveryEvidence(result: ProbeResult) {
  return {
    name: "isolated-process-restart",
    status: result.restartAttempted
      ? result.restartPassed
        ? "passed"
        : "failed"
      : "unmeasured",
    recoverySeconds:
      result.recoveryMs === null ? null : result.recoveryMs / 1000,
    lostAccepted: 0,
    duplicateEffects: 0,
    privacyBypass: false,
  };
}

export function collectionDiagnostics(result: ProbeResult) {
  const loadSpanMs = Math.max(
    dogfoodProtocol.attempts * dogfoodProtocol.spacingMs,
    ...result.rows.map((row) => row.scheduledMs + row.latencyMs),
  );

  return {
    offeredPerSecond: 1000 / dogfoodProtocol.spacingMs,
    completedPerSecond: (attemptCounts(result).completed * 1000) / loadSpanMs,
    loadSpanMs,
    peakRssBytes: result.peakRssBytes,
    rssSamples: result.rssSamples,
  };
}

export function collectionEvidence(
  repo: Repo,
  target: ReturnType<typeof buildTarget>,
  result: ProbeResult,
  artifactHash: string,
  unchanged: boolean,
) {
  return operationalEvidence.parse({
    version: 1,
    repository: operationalRepository(repo),
    sourceCommit: target.commit,
    imageHash: null,
    configHash: digest(JSON.stringify(dogfoodProtocol)),
    policyHash: operationalPolicyHash(dogfoodPolicy),
    workload: dogfoodPolicy.workload,
    workloadHash: digest(JSON.stringify(dogfoodProtocol)),
    datasetHash: digest(JSON.stringify(fixtureSources())),
    harnessVersion: harnessIdentity(),
    ...hostResources(),
    deployment: "isolated-stdio/" + target.artifact,
    mode: "local",
    model: null,
    corpusHash: null,
    startedAt: result.startedAt,
    endedAt: result.endedAt,
    durationSeconds:
      (Date.parse(result.endedAt) - Date.parse(result.startedAt)) / 1000,
    ...collectionState(result, unchanged),
    coordinatedOmissionCorrected:
      result.rows.length === dogfoodProtocol.attempts,
    metrics: collectionMetrics(result),
    faults: [recoveryEvidence(result)],
    queues: [],
    costBasis: null,
    artifactHash,
    privacy: "content-free-aggregates",
    provenance: {
      suite: dogfoodProtocol.version,
      appBuild: "node/" + target.artifact,
      routingHash: digest("isolated-stdio/no-network/v1"),
      sourceTreeHash: target.tree,
      stage: "worktree",
    },
  });
}

export async function collectDogfood(repo: Repo, targetRoot: string) {
  const policy = qualityPolicy(repo).settings.operational;

  if (
    !policy ||
    operationalPolicyHash(policy) !== operationalPolicyHash(dogfoodPolicy)
  )
    throw Error(
      "Run operational:dogfood init in this reporting checkout first",
    );
  const target = buildTarget(targetRoot);
  const result = await measuredProbe(join(targetRoot, "dist/server.js"));
  let unchanged = false;

  try {
    unchanged =
      JSON.stringify(sourceIdentity(targetRoot)) ===
        JSON.stringify({ commit: target.commit, tree: target.tree }) &&
      targetArtifact(targetRoot) === target.artifact;
  } catch {
    unchanged = false;
  }

  const raw =
    JSON.stringify(
      {
        version: 1,
        protocol: dogfoodProtocol,
        target,
        harness: harnessIdentity(),
        unchanged,
        diagnostics: collectionDiagnostics(result),
        result,
      },
      null,
      2,
    ) + "\n";

  const directory = join(repo.local, "operational-collections", randomUUID());
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "raw.json"), raw, { flag: "wx" });

  const evidence = collectionEvidence(
    repo,
    target,
    result,
    digest(raw),
    unchanged,
  );

  writeFileSync(
    join(directory, "evidence.json"),
    JSON.stringify(evidence, null, 2) + "\n",
    { flag: "wx" },
  );

  return { directory, evidence, diagnostics: collectionDiagnostics(result) };
}

export const reportingServer = fileURLToPath(
  new URL("./server.js", import.meta.url),
);
