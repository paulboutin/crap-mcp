import { lstatSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { safeFile, workFiles, type Repo } from "./files.ts";
import {
  fileLineLimit,
  structureMatches,
  type StructurePolicy,
} from "./structure-policy.ts";
import type { PatternSink } from "./pattern-evidence.ts";
import type { CheckRun } from "./check-history.ts";

function finding(
  sink: PatternSink,
  file: string,
  rule: string,
  message: string,
  action: string,
) {
  sink.add({
    tool: "CRAP structure",
    file,
    rule: "structure/" + rule,
    line: null,
    column: null,
    message,
    action,
  });
}

function checkPath(sink: PatternSink, policy: StructurePolicy, file: string) {
  if (
    policy.allowedPaths &&
    !policy.allowedPaths.some((pattern) => matchesGlob(file, pattern))
  )
    finding(
      sink,
      file,
      "allowed-path",
      "Source file is outside the allowed directory paths.",
      "Move this responsibility into an approved directory and update its imports and tests. Change the project policy only when the architecture intentionally changes.",
    );
}

function checkFile(
  sink: PatternSink,
  policy: StructurePolicy,
  file: string,
  lines: number,
) {
  checkPath(sink, policy, file);
  const limit = fileLineLimit(file, policy);

  const baseline = Object.hasOwn(policy.baseline, file)
    ? policy.baseline[file]
    : undefined;

  const maximum = baseline ?? limit;

  if (lines > maximum)
    finding(
      sink,
      file,
      "max-lines",
      `${lines} nonblank lines exceed the ${maximum}-line limit${baseline ? " (baseline allowance)" : ""}.`,
      "Separate responsibilities behind cohesive APIs and preserve behavior with focused tests. Do not compress formatting, create numbered parts, suppress the check, or raise the baseline to make it pass.",
    );

  if (baseline !== undefined && (lines < baseline || baseline <= limit))
    finding(
      sink,
      file,
      "baseline-stale",
      `Baseline ${baseline} is no longer valid: this file has ${lines} nonblank lines and its normal limit is ${limit}.`,
      lines <= limit
        ? "Remove this file's baseline entry. It now follows the normal file-size limit."
        : `Lower this file's baseline entry to ${lines}; its allowance must shrink with the file.`,
    );
}

function inspectFile(
  repo: Repo,
  sink: PatternSink,
  file: string,
  seen: Set<string>,
) {
  if (!lstatSync(join(repo.root, file), { throwIfNoEntry: false }))
    return false;
  const source = readFileSync(safeFile(repo.root, file), "utf8");
  seen.add(file);

  const lines = source
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim().length > 0).length;

  checkFile(sink, repo.config.structure!, file, lines);

  return true;
}

function checkBaselines(
  sink: PatternSink,
  policy: StructurePolicy,
  seen: Set<string>,
) {
  for (const file of Object.keys(policy.baseline)) {
    if (seen.has(file)) continue;
    finding(
      sink,
      file,
      "baseline-stale",
      "Baseline entry has no assessed source file.",
      "Remove entries for deleted, renamed or intentionally excluded files. New paths do not inherit an old file's allowance. Restore unreadable source before changing its baseline.",
    );
  }
}

export function structureMetrics(repo: Repo, sink: PatternSink) {
  const policy = repo.config.structure;

  if (!policy) return undefined;
  const start = sink.data.findings.length;
  const seen = new Set<string>();
  let files = 0;
  let error: string | null = null;

  for (const file of workFiles(repo)) {
    if (!structureMatches(file, policy)) continue;

    try {
      if (inspectFile(repo, sink, file, seen)) files++;
    } catch (cause) {
      error = "Some structure inputs could not be assessed.";
      finding(
        sink,
        file,
        "unreadable",
        String(cause),
        "Restore a readable regular file inside the repository and rerun the check. Unreadable or symlinked source cannot count as passing.",
      );
    }
  }

  checkBaselines(sink, policy, seen);

  const rules: Record<string, number> = {};
  const findings = sink.data.findings.slice(start);

  for (const item of findings) rules[item.rule] = (rules[item.rule] ?? 0) + 1;

  return { files, violations: findings.length, rules, error };
}

export function applyStructure(
  repo: Repo,
  sink: PatternSink,
  lint: CheckRun["lint"],
) {
  const result = structureMetrics(repo, sink);

  if (!result) return;
  sink.data.notes.push(
    `Structure: ${result.files} files checked; ${result.violations} violations; ${Object.keys(repo.config.structure!.baseline).length} explicit baseline entries.`,
  );
  lint.violations += result.violations;

  for (const [rule, count] of Object.entries(result.rules))
    lint.rules[rule] = count;

  if (result.error)
    lint.error = [lint.error, result.error].filter(Boolean).join("; ");
}
