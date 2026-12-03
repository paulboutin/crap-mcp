import { z } from "zod";
import { gateNames, operationalAxes } from "./operational-schema.ts";
import { compareOperational } from "./operational-score.ts";
import { metricChanges } from "./operational-comparison.ts";
import type { OperationalReport } from "./operational-store.ts";

const axisBudget = z
  .object({
    axis: z.enum(operationalAxes),
    minimumScore: z.number().min(0).max(100),
  })
  .strict();

const exemption = z
  .object({
    gate: z.enum(gateNames),
    reason: z.string().trim().min(10).max(1000),
  })
  .strict();

const regression = z
  .object({
    metric: z.string().min(1),
    absolute: z.number().nonnegative(),
    percent: z.number().min(0).max(1000),
  })
  .strict();

export const operationalGateConfig = z
  .object({
    version: z.literal(1),
    workload: z.string().min(1),
    axes: z.array(axisBudget).min(1),
    allowUnmeasuredGates: z.array(exemption),
    regressions: z.array(regression),
  })
  .strict()
  .refine((c) => {
    const axes = c.axes.map((a) => a.axis);

    return new Set(axes).size === axes.length;
  }, "Duplicate axis")
  .refine(
    (c) =>
      new Set(c.allowUnmeasuredGates.map((g) => g.gate)).size ===
      c.allowUnmeasuredGates.length,
    "Duplicate gate",
  )
  .refine(
    (c) =>
      new Set(c.regressions.map((r) => r.metric)).size === c.regressions.length,
    "Duplicate regression metric",
  );

export type GateConfig = z.infer<typeof operationalGateConfig>;

export type GateIdentity = { commit: string; tree: string; artifact: string };

function identityFailures(report: OperationalReport, expected: GateIdentity) {
  const e = report.evidence,
    failures: string[] = [];

  if (e?.sourceCommit !== expected.commit)
    failures.push("Evidence does not measure HEAD");

  if (e?.provenance?.sourceTreeHash !== expected.tree)
    failures.push("Source contents differ from evidence");

  if (e?.provenance?.appBuild !== "node/" + expected.artifact)
    failures.push("Built artifact differs from evidence");

  return failures;
}

function evidenceFailures(report: OperationalReport, config: GateConfig) {
  const e = report.evidence;

  if (!e) return ["No evidence imported"];
  const failures = [...report.problems];

  if (e.status !== "completed") failures.push("Harness " + e.status);

  if (e.attempts.incomplete) failures.push("Incomplete offered attempts");

  if (e.workload !== config.workload)
    failures.push("Gate workload differs from evidence");

  for (const name of gateNames) {
    const allowed = config.allowUnmeasuredGates.some((g) => g.gate === name);

    if (
      e.gates[name] === "failed" ||
      (e.gates[name] === "unmeasured" && !allowed)
    )
      failures.push(name + ": " + e.gates[name]);
  }

  return failures;
}

function faultFailures(report: OperationalReport, config: GateConfig) {
  const faults = report.evidence?.faults ?? [];

  const failures = report.axes.flatMap((a) =>
    a.qualification.state === "blocked" ? a.qualification.reasons : [],
  );

  if (config.axes.some((a) => a.axis === "reliability") && !faults.length)
    failures.push("Reliability needs a measured fault trial");

  for (const fault of faults)
    if (fault.status !== "passed")
      failures.push("Fault " + fault.name + ": " + fault.status);

  return failures;
}

function axisFailures(
  report: OperationalReport,
  budget: GateConfig["axes"][number],
) {
  const axis = report.axes.find((a) => a.axis === budget.axis);

  if (!axis || axis.score === null) return [budget.axis + ": unmeasured"];

  const failures = axis.metrics.flatMap((m) =>
    m.mandatory && m.meetsTarget !== true
      ? [m.id + ": mandatory target not met"]
      : [],
  );

  if (axis.score < budget.minimumScore)
    failures.push(budget.axis + ": score below " + budget.minimumScore);

  return failures;
}

function regressionFailure(
  before: OperationalReport,
  after: OperationalReport,
  rule: GateConfig["regressions"][number],
) {
  const metric = metricChanges(before, after, true).find(
    (m) => m.id === rule.metric,
  );

  const policy = after.policy?.axes;

  const definition = operationalAxes
    .flatMap((a) => policy?.[a] ?? [])
    .find((m) => m.id === rule.metric);

  if (!definition || metric?.change == null)
    return rule.metric + ": no eligible comparison";

  const worsening =
    definition.direction === "lower" ? metric.change : -metric.change;

  const tolerance = Math.max(
    rule.absolute,
    (Math.abs(metric.before!) * rule.percent) / 100,
  );

  return worsening > tolerance
    ? `${rule.metric}: worsening ${worsening} ${metric.unit} exceeds tolerance ${tolerance} ${metric.unit}`
    : null;
}

function regressionFailures(
  before: OperationalReport | undefined,
  after: OperationalReport,
  config: GateConfig,
) {
  if (!config.regressions.length) return [];

  if (!before?.evidence || !after.evidence)
    return ["Explicit baseline required for regression checks"];
  const comparison = compareOperational(before.evidence, after.evidence);

  if (!comparison.comparable)
    return ["Incompatible baseline: " + comparison.mismatches.join(", ")];

  return config.regressions.flatMap((r) => {
    const failure = regressionFailure(before, after, r);

    return failure ? [failure] : [];
  });
}

export function evaluateOperationalGate(
  report: OperationalReport,
  configuration: GateConfig,
  expected: GateIdentity,
  before?: OperationalReport,
) {
  const config = operationalGateConfig.parse(configuration);

  const failures = [
    ...new Set([
      ...identityFailures(report, expected),
      ...evidenceFailures(report, config),
      ...faultFailures(report, config),
      ...config.axes.flatMap((a) => axisFailures(report, a)),
      ...regressionFailures(before, report, config),
    ]),
  ];

  return {
    passed: failures.length === 0,
    configuration: config,
    scope: config.axes,
    snapshot: report.snapshot,
    baseline: before?.snapshot ?? null,
    failures,
    allowUnmeasuredGates: config.allowUnmeasuredGates,
    qualification: report.axes.map((a) => ({
      axis: a.axis,
      ...a.qualification,
    })),
    note: "This decision covers only configured CI checks. It does not change operational scores or qualification. Imported observations remain declarations by their collector.",
  };
}
