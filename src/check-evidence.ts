import { adapter } from "./languages.ts";
import { fingerprint } from "./coverage.ts";
import { digest, policy, type Repo } from "./files.ts";
import { qualityPolicy } from "./quality-policy.ts";
import { saved, type Snapshot } from "./scan.ts";
import type { CheckRun } from "./check-history.ts";

export function checkPolicy(repo: Repo) {
  const {
    operational: _operational,
    accessibilityRules: _accessibilityRules,
    accessibilityPalette: _palette,
    minColorblindScore: _colorTarget,
    minAccessibilityScore: _accessibilityTarget,
    securityRules: _securityRules,
    minSecurityScore: _target,
    ...settings
  } = qualityPolicy(repo).settings;

  return digest(
    JSON.stringify([
      settings,
      repo.config,
      ...repo.packs.map((id) => adapter(id).version),
    ]),
  );
}

export function bindCheck(
  repo: Repo,
  run: CheckRun,
  input: string,
  checkedInput: string,
) {
  if (
    checkedInput !== fingerprint(repo, true) ||
    run.policy !== checkPolicy(repo)
  ) {
    run.error = [run.error, "Inputs or settings changed during checks"]
      .filter(Boolean)
      .join("; ");

    return;
  }

  run.evidence = { input, checkedInput, policy: policy(repo) };
}

function recordedMetrics(repo: Repo, snapshot: Snapshot, run: CheckRun) {
  if (!run.run || run.run !== snapshot.run || !run.metrics) return false;
  const recorded = saved(repo, run.metrics.snapshot);

  return (
    recorded?.input === snapshot.input && recorded.policy === snapshot.policy
  );
}

function boundEvidence(
  snapshot: Snapshot,
  run: CheckRun,
  checkedInput: string,
) {
  if (!run.completedAt || run.phase !== "complete" || !run.evidence)
    return false;
  const evidence = run.evidence;

  return (
    evidence.input === snapshot.input &&
    evidence.policy === snapshot.policy &&
    evidence.checkedInput === checkedInput
  );
}

export function matchingCheck(
  repo: Repo,
  snapshot: Snapshot,
  runs: CheckRun[],
  historical = false,
) {
  const currentPolicy = checkPolicy(repo);
  const checkedInput = historical ? "" : fingerprint(repo, true);

  const matched = runs.find((run) => {
    if (run.suite !== snapshot.suite || run.policy !== currentPolicy)
      return false;

    if (historical || run.evidenceVersion !== 1)
      return recordedMetrics(repo, snapshot, run);

    if (run.run && run.run !== snapshot.run) return false;

    return boundEvidence(snapshot, run, checkedInput);
  });

  // Older receipts cannot establish the inputs of a native command.
  if (matched && matched.evidenceVersion !== 1)
    return { ...matched, tools: [] };

  return matched;
}
