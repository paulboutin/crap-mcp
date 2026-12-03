#!/usr/bin/env node
import { repository } from "./files.ts";
import { runOperationalCI } from "./operational-ci-run.ts";

const [command, snapshot, baseline, ...extra] = process.argv.slice(2);

if (
  extra.length ||
  !["collect", "check"].includes(command) ||
  (command === "collect" && snapshot) ||
  (command === "check" && !snapshot)
)
  throw Error("Usage: operational:ci collect | check SNAPSHOT [BASELINE]");

const result = await runOperationalCI(
  repository(process.cwd()),
  command,
  snapshot,
  baseline,
);

console.log(JSON.stringify(result, null, 2));

process.exitCode = result.passed ? 0 : 1;
