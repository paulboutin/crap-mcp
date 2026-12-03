import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cpus, totalmem, platform, arch, release } from "node:os";
import { digest, git } from "./files.ts";

export function directoryHash(directory: string): string {
  return digest(
    JSON.stringify(
      readdirSync(directory, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => {
          const path = join(directory, entry.name);

          if (entry.isSymbolicLink())
            throw Error("Build artifact must not be a symlink");

          return [
            entry.name,
            entry.isDirectory()
              ? directoryHash(path)
              : digest(readFileSync(path)),
          ];
        }),
    ),
  );
}

export function sourceIdentity(root: string) {
  if (git(root, "status", "--porcelain").trim())
    throw Error(
      "Operational collection requires a clean committed target checkout",
    );

  return {
    commit: git(root, "rev-parse", "HEAD").trim(),
    tree: digest(git(root, "ls-tree", "-r", "HEAD")),
  };
}

export function buildTarget(root: string) {
  const source = sourceIdentity(root);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

  if (pkg.name !== "crap-score-mcp")
    throw Error("This collector only runs crap-score-mcp checkouts");

  if (git(root, "ls-files", "dist").trim())
    throw Error("Build output must be untracked");
  // Always compile the committed target; an old ignored dist/ is not attestation.
  rmSync(join(root, "dist"), { recursive: true, force: true });
  execFileSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"],
    { cwd: root, timeout: 120000, stdio: "pipe" },
  );
  const artifact = targetArtifact(root);

  if (JSON.stringify(sourceIdentity(root)) !== JSON.stringify(source))
    throw Error("Source changed during build");

  return { ...source, artifact };
}

export function targetArtifact(root: string) {
  return digest(
    JSON.stringify([
      directoryHash(join(root, "dist")),
      directoryHash(join(root, "languages")),
      digest(readFileSync(join(root, "package-lock.json"))),
    ]),
  );
}

export function hostResources() {
  return {
    environment: [
      platform(),
      arch(),
      release(),
      process.version,
      digest(cpus()[0].model).slice(0, 12),
    ].join("/"),
    resources: [
      { name: "logical-cpus", value: cpus().length, unit: "count" },
      { name: "host-memory", value: totalmem(), unit: "bytes" },
    ],
  };
}
