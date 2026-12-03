import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, repository } from "../src/files.ts";
import { Desk } from "../src/service.ts";
import { saved } from "../src/scan.ts";

test("restart and repeated scans preserve snapshot bytes; pinned pages reuse the validated object", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "crap-retain-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  writeFileSync(
    join(root, "a.ts"),
    "export function choose(n: number) { if (n) return 1; return 0; }\n",
  );

  const repo = repository(root),
    first = new Desk(repo, false);

  const before = await first.refresh();

  const path = join(repo.store, before.id + ".json"),
    bytes = readFileSync(path);

  const restarted = new Desk(repo, false);
  const after = await restarted.refresh();
  assert.deepEqual(after, before);
  assert.deepEqual(readFileSync(path), bytes);
  assert.equal(
    restarted.base(undefined, before.id),
    after,
    "Pinned pages reuse the held object, rather than parsing its file again",
  );
  writeFileSync(
    join(root, "a.ts"),
    "export function choose(n: number) { return n; }\n",
  );
  const changed = await restarted.current();
  assert.notEqual(changed.id, before.id);
  assert.deepEqual(restarted.base(undefined, before.id), before);
  assert.deepEqual(saved(repo, before.id), before);
  assert.deepEqual(readFileSync(path), bytes);
  assert.throws(
    () => restarted.base(undefined, "a".repeat(64)),
    /Unknown task snapshot/,
  );
  assert.throws(() => restarted.base("HEAD", before.id), /Choose a starting/);

  const policyChanged = new Desk(
    { ...repo, config: { ...repo.config, suite: "different" } },
    false,
  );

  assert.throws(
    () => policyChanged.base(undefined, before.id),
    /policy differs/,
  );
});
