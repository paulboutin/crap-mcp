import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { repository, git } from "../dist/files.js";
import { receipt } from "../dist/coverage.js";
import { scan } from "../dist/scan.js";

if (process.platform !== "darwin")
  throw Error("This proof requires macOS, Swift/XCTest and xcrun llvm-cov");

const root = mkdtempSync(join(tmpdir(), "crap-native-suites-"));

function write(path, text) {
  writeFileSync(join(root, path), text);
}

for (const dir of [
  "relay",
  "Sources/Native",
  "Tests/NativeTests",
  "tests",
  "scripts",
  "coverage",
])
  mkdirSync(join(root, dir), { recursive: true });

write(".gitignore", "coverage/\n.build/\n.swiftpm/\n");

write("package.json", '{"type":"module"}\n');

write(
  "relay/value.ts",
  "export function choose(value: boolean) {\n  if (value) return 1;\n\n  return 0;\n}\n",
);

write(
  "tests/relay.test.mjs",
  `import assert from 'node:assert/strict';
import { choose } from '../relay/value.ts';

assert.equal(choose(true), 1);

assert.equal(choose(false), 0);
`,
);

write(
  "Package.swift",
  `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "NativeCoverage", platforms: [.macOS(.v13)],
  products: [.library(name: "Native", targets: ["Native"])],
  targets: [.target(name: "Native"), .testTarget(name: "NativeTests", dependencies: ["Native"])])
`,
);

write(
  "Sources/Native/Value.swift",
  `public func doubled(_ value: Int) -> Int {
  if value < 0 { return 0 }
  return value * 2
}
`,
);

write(
  "Tests/NativeTests/ValueTests.swift",
  `import XCTest
@testable import Native
final class ValueTests: XCTestCase {
  func testDoubled() {
    XCTAssertEqual(doubled(2), 4)
    XCTAssertEqual(doubled(-1), 0)
  }
}
`,
);

write(
  "scripts/native.sh",
  `#!/bin/bash
set -euo pipefail
swift test --build-system native --enable-code-coverage > coverage/swift-test.log 2>&1
bin_path=$(swift build --build-system native --show-bin-path)
xcrun llvm-cov export "$bin_path/NativeCoveragePackageTests.xctest/Contents/MacOS/NativeCoveragePackageTests" \\
  -instr-profile "$bin_path/codecov/default.profdata" -format=lcov > coverage/native.info
`,
);

write(
  ".crap.json",
  JSON.stringify(
    {
      suite: "relay-unit",
      command: [
        process.execPath,
        "--experimental-test-coverage",
        "--test-coverage-include=**/relay/*.ts",
        "--test-reporter=lcov",
        "--test-reporter-destination=coverage/relay.info",
        "--test",
        "tests/relay.test.mjs",
      ],
      report: "coverage/relay.info",
      exclude: ["Tests/", "tests/", "scripts/", "Package.swift"],
      additionalSuites: [
        {
          suite: "native-xctest",
          command: ["bash", "scripts/native.sh"],
          report: "coverage/native.info",
          include: ["Sources/Native/"],
          toolchain: ["xcrun", "swift", "--version"],
        },
      ],
    },
    null,
    2,
  ),
);

git(root, "init", "-b", "main");

git(root, "add", ".");

git(
  root,
  "-c",
  "user.name=Coverage proof",
  "-c",
  "user.email=proof@example.org",
  "commit",
  "-m",
  "mixed-language fixture",
);

const checker = fileURLToPath(
  new URL("../dist/project-check.js", import.meta.url),
);

const log = root + ".log";

console.log("Native proof checkout: " + root);

const result = spawnSync(
  process.execPath,
  [checker, "Node coverage and native XCTest proof"],
  { cwd: root, encoding: "utf8", timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
);

writeFileSync(log, result.stdout + result.stderr);

assert.equal(
  result.status,
  0,
  "Project check failed; inspect " +
    log +
    " and " +
    join(root, "coverage/swift-test.log"),
);

const repo = repository(root);
const run = receipt(repo);

assert.deepEqual(
  run.group.suites.map((s) => s.status),
  ["passed", "passed"],
);

const snapshot = await scan(repo, { done: 0, total: 0 }, new Map());

assert.equal(snapshot.complete, true);

assert.equal(snapshot.rows.length, 2);

assert.ok(snapshot.rows.every((row) => row.coverage.percent === 100));

assert.match(
  readFileSync(join(root, "coverage/swift-test.log"), "utf8"),
  /Executed 1 test/,
);

const toolchain = execFileSync("xcrun", ["swift", "--version"], {
  encoding: "utf8",
}).trim();

assert.equal(run.group.suites[1].toolchain, toolchain);

console.log(
  JSON.stringify(
    {
      root,
      log,
      commit: run.group.commit,
      suite: run.suite,
      functions: snapshot.rows.map((row) => ({
        file: row.file,
        coverage: row.coverage.percent,
        crap: row.score,
        suite: row.coverage.suite,
      })),
    },
    null,
    2,
  ),
);
