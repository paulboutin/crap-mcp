import { readFileSync, mkdirSync, writeFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { digest, type Repo } from "./files.ts";
import { sourceIdentity, targetArtifact } from "./operational-build.ts";
import {
  operationalGateConfig,
  evaluateOperationalGate,
} from "./operational-gate.ts";
import { operationalReport, reviewOperational } from "./operational-store.ts";
import { operationalMarkdown, cell } from "./operational-card.ts";
import { collectDogfood } from "./operational-collection.ts";
import { localClient, callLocal } from "./operational-client.ts";
import { z } from "zod";

export function checkOperationalGate(
  repo: Repo,
  snapshot: string,
  baseline?: string,
) {
  const text = readFileSync(
    join(repo.root, ".crap-operational-ci.json"),
    "utf8",
  );

  const config = operationalGateConfig.parse(JSON.parse(text));

  const expected = {
    ...sourceIdentity(repo.root),
    artifact: targetArtifact(repo.root),
  };

  const report = operationalReport(repo, snapshot);
  const previous = baseline ? operationalReport(repo, baseline) : undefined;

  return {
    ...evaluateOperationalGate(report, config, expected, previous),
    configHash: digest(text),
    expected,
    evaluatedAt: report.evaluatedAt,
  };
}

async function collectSnapshot(repo: Repo, directory: string) {
  const result = await collectDogfood(repo, repo.root);
  cpSync(result.directory, join(directory, "collection"), { recursive: true });

  const session = await localClient(
    join(repo.root, "dist/server.js"),
    repo.root,
  );

  try {
    const imported = await callLocal(
      session.client,
      "import_operational_evidence",
      { evidence: result.evidence },
    );

    return z.object({ snapshot: z.string() }).parse(JSON.parse(imported))
      .snapshot;
  } finally {
    await session.client.close();
  }
}

function saveGateReport(
  repo: Repo,
  directory: string,
  snapshot: string,
  baseline?: string,
) {
  const decision = checkOperationalGate(repo, snapshot, baseline);

  const report = baseline
    ? reviewOperational(repo, baseline, snapshot)
    : operationalReport(repo, snapshot);

  const card = operationalMarkdown(report);

  const status = decision.passed
    ? "Configured CI checks passed"
    : "Configured CI checks failed";

  const failures = decision.failures.map(cell).join("; ") || "none";

  const exemptions =
    decision.allowUnmeasuredGates
      .map((g) => cell(g.gate + ": " + g.reason))
      .join("; ") || "none";

  const markdown =
    `## ${status}\n\n${decision.note}\n\nFailures: ${failures}\n\nAllowed unmeasured gates: ${exemptions}\n\n` +
    card;

  writeFileSync(
    join(directory, "gate.json"),
    JSON.stringify(decision, null, 2) + "\n",
    { flag: "wx" },
  );
  writeFileSync(join(directory, "report.md"), markdown, { flag: "wx" });
  writeFileSync(
    join(directory, "evidence.json"),
    JSON.stringify(report.evidence, null, 2) + "\n",
    { flag: "wx" },
  );

  return { ...decision, directory };
}

export async function runOperationalCI(
  repo: Repo,
  command: string,
  snapshot?: string,
  baseline?: string,
) {
  const directory = join(
    repo.root,
    ".crap-local",
    "operational-ci",
    randomUUID(),
  );

  mkdirSync(directory, { recursive: true });

  try {
    // Validate opt-in configuration before starting any workload.
    operationalGateConfig.parse(
      JSON.parse(
        readFileSync(join(repo.root, ".crap-operational-ci.json"), "utf8"),
      ),
    );

    const selected =
      command === "collect" ? await collectSnapshot(repo, directory) : snapshot;

    if (!selected) throw Error("A snapshot is required");

    return saveGateReport(repo, directory, selected, baseline);
  } catch (error) {
    const failure = { passed: false, directory, error: String(error) };
    writeFileSync(
      join(directory, "error.json"),
      JSON.stringify(failure, null, 2) + "\n",
      { flag: "wx" },
    );

    return failure;
  }
}
