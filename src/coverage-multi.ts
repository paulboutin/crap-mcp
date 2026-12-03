import { spawnSync, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fingerprint, receiptSchema, type Receipt } from "./coverage.ts";
import {
  git,
  checkConfig,
  maybeRevision,
  safeFile,
  eligible,
  writeJson,
  type Repo,
} from "./files.ts";
import { importReport } from "./importers.ts";
import {
  coveragePlan,
  coverageSuiteName,
  sourceSuite,
  type CoverageSuite,
} from "./coverage-plan.ts";
import { reportHash, reportStamp } from "./coverage-report.ts";
import type { SuiteAttempt } from "./coverage-attestation.ts";

export class SuiteFailed extends Error {}

export type SuiteProgress = (attempts: SuiteAttempt[]) => void;

function stable(repo: Repo, commit: string, input: string) {
  checkConfig(repo);

  if (
    maybeRevision(repo.root, "HEAD") !== commit ||
    fingerprint(repo) !== input ||
    git(repo.root, "status", "--porcelain=v1") !== ""
  )
    throw Error(
      "Inputs or HEAD changed during coverage suites; no combined coverage recorded",
    );
}

function identity(repo: Repo, spec: CoverageSuite) {
  if (!spec.toolchain) return undefined;

  return execFileSync(spec.toolchain[0], spec.toolchain.slice(1), {
    cwd: repo.root,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 65536,
  }).trim();
}

function execute(repo: Repo, spec: CoverageSuite) {
  const result = spawnSync(spec.command[0], spec.command.slice(1), {
    cwd: repo.root,
    stdio: "inherit",
  });

  if (result.error) throw result.error;

  if (result.status !== 0)
    throw new SuiteFailed("Coverage suite " + spec.suite + " did not pass");
}

function coveredFiles(
  repo: Repo,
  plan: CoverageSuite[],
  spec: CoverageSuite,
  path: string,
) {
  const imported = importReport(repo.root, path);
  const files: Receipt["files"] = {};
  const functions: NonNullable<Receipt["functions"]> = {};

  for (const [file, lines] of imported.lines) {
    if (!eligible(repo, file) || sourceSuite(plan, file).suite !== spec.suite)
      continue;
    safeFile(repo.root, file);
    files[file] = [...lines].sort((a, b) => a[0] - b[0]);
    functions[file] = imported.functions[file] ?? [];
  }

  if (!Object.keys(files).length)
    throw Error(
      "Suite " +
        spec.suite +
        " has no executable lines in its assigned source scope",
    );

  return { files, functions };
}

function collect(
  repo: Repo,
  plan: CoverageSuite[],
  spec: CoverageSuite,
  attempt: SuiteAttempt,
) {
  const path = resolve(repo.root, spec.report);
  const before = reportStamp(path);
  attempt.toolchain = identity(repo, spec);
  execute(repo, spec);

  if (!reportStamp(path) || before === reportStamp(path))
    throw Error("Suite " + spec.suite + " did not produce a new report");

  if (identity(repo, spec) !== attempt.toolchain)
    throw Error("Toolchain changed during suite " + spec.suite);
  attempt.reportHash = reportHash(path);
  const coverage = coveredFiles(repo, plan, spec, path);

  if (attempt.reportHash !== reportHash(path))
    throw Error("Coverage report changed during import");
  attempt.files = Object.keys(coverage.files).length;

  return coverage;
}

function preflight(repo: Repo, report: string, plan: CoverageSuite[]) {
  if (resolve(repo.root, report) !== resolve(repo.root, plan[0].report))
    throw Error("Report must match the configured primary coverage report");
  const commit = maybeRevision(repo.root, "HEAD");

  if (!commit || git(repo.root, "status", "--porcelain=v1") !== "")
    throw Error(
      "Multi-suite coverage requires a clean committed checkout; ignore generated reports first",
    );

  for (const spec of plan) {
    if (
      spec.report.endsWith(".xcresult") &&
      existsSync(resolve(repo.root, spec.report))
    )
      throw Error(
        "Use an absent result bundle path for a fresh recorder-controlled run: " +
          spec.report,
      );
  }

  return commit;
}

function checkpoint(
  repo: Repo,
  context: { id: string; commit: string; input: string },
  suites: SuiteAttempt[],
  step: number,
  progress?: SuiteProgress,
) {
  writeJson(
    join(repo.local, "coverage-attempts", context.id + "-" + step + ".json"),
    {
      ...context,
      suites,
    },
  );
  progress?.(suites);
}

function ensureReports(repo: Repo, suites: SuiteAttempt[]) {
  for (const suite of suites) {
    if (reportHash(resolve(repo.root, suite.report)) !== suite.reportHash)
      throw Error(
        "An earlier suite report changed; no combined coverage recorded",
      );
  }
}

export function recordMultiple(
  repo: Repo,
  report: string,
  progress?: SuiteProgress,
) {
  mkdirSync(repo.local, { recursive: true });
  const lock = join(repo.local, "coverage-lock");

  try {
    mkdirSync(lock);
  } catch {
    throw Error(
      "A multi-suite recorder owns coverage-lock; verify its process has ended before recovering a stale lock",
    );
  }

  try {
    writeJson(join(lock, "owner.json"), {
      pid: process.pid,
      at: new Date().toISOString(),
    });
    checkConfig(repo);

    return recordGroup(repo, report, progress);
  } finally {
    rmSync(lock, { recursive: true });
  }
}

function recordGroup(repo: Repo, report: string, progress?: SuiteProgress) {
  const plan = coveragePlan(repo);
  const commit = preflight(repo, report, plan);
  const input = fingerprint(repo);
  const id = randomUUID();
  const context = { id, commit, input };
  const suites: SuiteAttempt[] = [];
  const files: Receipt["files"] = {};
  const functions: NonNullable<Receipt["functions"]> = {};
  const owners: Record<string, string> = {};
  writeJson(join(repo.local, "coverage-active.json"), { run: id });

  for (const spec of plan) {
    const attempt: SuiteAttempt = {
      suite: spec.suite,
      command: spec.command,
      report: spec.report,
      include: spec.include,
      toolchainCommand: spec.toolchain,
      run: randomUUID(),
      at: new Date().toISOString(),
      status: "running",
    };

    suites.push(attempt);
    checkpoint(repo, context, suites, suites.length * 2, progress);

    try {
      const result = collect(repo, plan, spec, attempt);
      stable(repo, commit, input);
      Object.assign(files, result.files);
      Object.assign(functions, result.functions);

      for (const file of Object.keys(result.files)) owners[file] = spec.suite;
      attempt.status = "passed";
      attempt.completedAt = new Date().toISOString();
    } catch (error) {
      attempt.status = error instanceof SuiteFailed ? "failed" : "unverified";
      attempt.error = String(error);
      attempt.completedAt = new Date().toISOString();
      checkpoint(repo, context, suites, suites.length * 2 + 1, progress);
      throw error;
    }

    checkpoint(repo, context, suites, suites.length * 2 + 1, progress);
  }

  ensureReports(repo, suites);
  stable(repo, commit, input);

  const result = receiptSchema.parse({
    suite: coverageSuiteName(repo),
    snapshot: input,
    run: id,
    at: new Date().toISOString(),
    files,
    functions,
    owners,
    group: {
      commit,
      input,
      suites,
      runtime: {
        executable: process.execPath,
        version: process.version,
        architecture: process.arch,
      },
    },
  });

  writeJson(join(repo.local, "coverage-runs", id + ".json"), result);
  writeJson(join(repo.local, "coverage.json"), result);

  return { run: id, snapshot: input, files: Object.keys(files).length };
}
