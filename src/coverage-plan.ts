import { z } from "zod";
import { resolve } from "node:path";
import type { Repo } from "./files.ts";

const command = z.array(z.string().min(1)).min(1);

const prefix = z
  .string()
  .regex(/^(?:[A-Za-z0-9_.-]+\/)+$/)
  .refine((path) => {
    return !path.split("/").some((part) => part === "." || part === "..");
  }, "Use literal repository-relative directory prefixes ending in /");

export const additionalSuite = z
  .object({
    suite: z.string().min(1),
    command,
    report: z.string().min(1),
    include: z.array(prefix).min(1).max(100),
    toolchain: command,
  })
  .strict();

export interface CoverageSuite {
  suite: string;
  command: string[];
  report: string;
  include?: string[];
  toolchain?: string[];
}

export function coverageSuiteName(repo: Repo) {
  return [
    repo.config.suite,
    ...(repo.config.additionalSuites ?? []).map((s) => s.suite),
  ].join(" + ");
}

export function coveragePlan(repo: Repo): CoverageSuite[] {
  if (!repo.config.command)
    throw Error("A primary coverage command is required");

  const plan = [
    {
      suite: repo.config.suite,
      command: repo.config.command,
      report: repo.config.report ?? "coverage/lcov.info",
    },
    ...(repo.config.additionalSuites ?? []),
  ];

  if (new Set(plan.map((s) => s.suite)).size !== plan.length)
    throw Error("Coverage suite names must be unique");

  if (
    new Set(plan.map((s) => resolve(repo.root, s.report))).size !== plan.length
  )
    throw Error("Coverage suites must use separate reports");
  const scopes = (repo.config.additionalSuites ?? []).flatMap((s) => s.include);

  if (
    scopes.some((path, i) =>
      scopes.some((other, j) => i !== j && path.startsWith(other)),
    )
  )
    throw Error("Coverage suite source scopes must not overlap");

  return plan;
}

export function sourceSuite(plan: CoverageSuite[], file: string) {
  return (
    plan.slice(1).find((s) => {
      return s.include?.some((prefix) => file.startsWith(prefix));
    }) ?? plan[0]
  );
}
