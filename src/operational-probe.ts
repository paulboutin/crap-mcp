import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, git, repository } from "./files.ts";
import { localClient, readPage } from "./operational-client.ts";
import { pacedLoad, until, type LoadAttempt } from "./operational-load.ts";
import { dogfoodProtocol, fixtureSources } from "./operational-protocol.ts";

export function fixture() {
  const root = mkdtempSync(join(tmpdir(), "crap-operational-"));
  git(root, "init", "-b", "main");
  writeFileSync(join(root, ".gitignore"), ".crap-local/\n");

  for (const item of fixtureSources())
    writeFileSync(join(root, item.file), item.source);
  git(root, "add", ".");

  return root;
}

function rss(pid: number | null) {
  if (!pid) return null;

  try {
    const bytes =
      Number(
        execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
          encoding: "utf8",
          timeout: 500,
        }).trim(),
      ) * 1024;

    return bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

async function restart(
  server: string,
  root: string,
  snapshot: string,
  start: number,
) {
  const remaining = Math.max(
    1,
    Math.ceil(dogfoodProtocol.recoveryTimeoutMs - (performance.now() - start)),
  );

  const signal = AbortSignal.timeout(remaining);
  const session = await localClient(server, root, signal);

  try {
    await readPage(session.client, snapshot, signal);

    return performance.now() - start;
  } finally {
    await session.client.close();
  }
}

async function sampledLoad(
  session: Awaited<ReturnType<typeof localClient>>,
  snapshot: string,
) {
  const samples: number[] = [];

  const sample = () => {
    const value = rss(session.transport.pid);

    if (value !== null) samples.push(value);
  };

  sample();
  const timer = setInterval(sample, 100);

  try {
    const rows = await pacedLoad(dogfoodProtocol, async (_, signal) => {
      await readPage(session.client, snapshot, signal);
    });

    return {
      rows,
      rssSamples: samples.length,
      peakRssBytes: samples.length ? Math.max(...samples) : null,
    };
  } finally {
    clearInterval(timer);
  }
}

async function recover(
  session: Awaited<ReturnType<typeof localClient>>,
  server: string,
  root: string,
  snapshot: string,
  path: string,
  savedHash: string,
) {
  const started = performance.now();

  try {
    // Only the child owned by this harness may be terminated.
    if (!session.transport.pid) throw Error("No owned child process");
    process.kill(session.transport.pid, "SIGKILL");
    await session.client.close();
    const recoveryMs = await restart(server, root, snapshot, started);

    return {
      recoveryMs,
      restartPassed: digest(readFileSync(path)) === savedHash,
    };
  } catch {
    return { recoveryMs: null, restartPassed: false };
  }
}

export interface ProbeResult {
  startedAt: string;
  endedAt: string;
  rows: LoadAttempt[];
  recoveryMs: number | null;
  restartPassed: boolean;
  restartAttempted: boolean;
  peakRssBytes: number | null;
  rssSamples: number;
  windowOverrun: boolean;
  fixtureIntact: boolean | null;
}

export async function probe(server: string): Promise<ProbeResult> {
  const root = fixture();
  let session: Awaited<ReturnType<typeof localClient>> | undefined;

  try {
    session = await localClient(server, root);
    const snapshot = await readPage(session.client);
    const path = join(repository(root).store, snapshot + ".json");
    const savedHash = digest(readFileSync(path));

    const result: ProbeResult = {
      startedAt: new Date().toISOString(),
      endedAt: "",
      rows: [],
      recoveryMs: null,
      restartPassed: false,
      restartAttempted: false,
      peakRssBytes: null,
      rssSamples: 0,
      windowOverrun: false,
      fixtureIntact: null,
    };

    const deadline = performance.now() + dogfoodProtocol.durationMs;
    result.endedAt = new Date(
      Date.parse(result.startedAt) + dogfoodProtocol.durationMs,
    ).toISOString();
    Object.assign(result, await sampledLoad(session, snapshot));
    result.restartAttempted = true;
    Object.assign(
      result,
      await recover(session, server, root, snapshot, path, savedHash),
    );

    result.fixtureIntact = fixtureSources().every(
      (item) => readFileSync(join(root, item.file), "utf8") === item.source,
    );
    result.windowOverrun = performance.now() > deadline;

    if (result.windowOverrun) result.endedAt = new Date().toISOString();
    await until(deadline);

    return result;
  } finally {
    await session?.client.close();
    rmSync(root, { recursive: true, force: true });
  }
}
