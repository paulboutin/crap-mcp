#!/usr/bin/env node
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { repository } from "./files.ts";
import {
  initializeDogfood,
  collectDogfood,
  reportingServer,
} from "./operational-collection.ts";
import { localClient, callLocal } from "./operational-client.ts";
import { z } from "zod";

const [command, first, second, ...extra] = process.argv.slice(2);
const repo = repository(process.cwd());

if (extra.length) throw Error("Too many arguments");

if (command === "init" && !first) {
  initializeDogfood(repo);
  console.log(
    "Local operational policy initialized. Review and commit the team manifest before measuring this checkout.",
  );
} else if (command === "collect" && first && !second) {
  const result = await collectDogfood(repo, resolve(first));
  const session = await localClient(reportingServer, repo.root);

  try {
    const imported = z.object({ snapshot: z.string() }).parse(
      JSON.parse(
        await callLocal(session.client, "import_operational_evidence", {
          evidence: result.evidence,
        }),
      ),
    );

    const card = await callLocal(session.client, "get_operational_scorecard", {
      snapshot: imported.snapshot,
      format: "markdown",
    });

    writeFileSync(result.directory + "/report.md", card, { flag: "wx" });
    console.log(
      "Load diagnostics (not capacity): " + JSON.stringify(result.diagnostics),
    );
    console.log(
      card +
        "\n\nRaw evidence: " +
        result.directory +
        "\nSnapshot: " +
        imported.snapshot,
    );

    if (
      result.evidence.status !== "completed" ||
      result.evidence.gates.slo === "failed" ||
      result.evidence.gates["accepted-data"] === "failed"
    )
      process.exitCode = 1;
  } finally {
    await session.client.close();
  }
} else if (command === "compare" && first && second) {
  const session = await localClient(reportingServer, repo.root);

  try {
    console.log(
      await callLocal(session.client, "review_operational_changes", {
        before: first,
        after: second,
        format: "markdown",
      }),
    );
  } finally {
    await session.client.close();
  }
} else {
  throw Error(
    "Usage: operational:dogfood init | collect TARGET_CHECKOUT | compare BEFORE_SNAPSHOT AFTER_SNAPSHOT",
  );
}
