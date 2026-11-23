# Coverage from multiple test suites

A checkout's original `suite`, `command` and `report` still define its primary test suite. `checks` records additional command outcomes; it does not import those commands' coverage. Previously completed `.xcresult` bundles cannot be retroactively certified by the recorder.

The optional `additionalSuites` configuration runs the primary command, then each additional suite in order. Every suite must pass and produce fresh line-level coverage in its assigned source directories. The recorder publishes one combined receipt only after all suites pass on the same unchanged commit and inputs. It retains separate suite identities, commands, toolchain output, report hashes and file ownership. A wrapper that merges reports externally remains possible with the single-suite interface, but it does not provide this per-suite evidence.

## Configuration

This example preserves an existing relay test command and adds an iOS suite. Replace the native project, scheme and simulator in the tracked script with those used by your project.

```json
{
  "suite": "relay-unit",
  "command": ["npm", "--prefix", "apps/relay", "run", "test:coverage"],
  "report": "apps/relay/coverage/lcov.info",
  "additionalSuites": [
    {
      "suite": "ios-unit",
      "command": ["bash", "scripts/ios-coverage.sh"],
      "report": "coverage/ios.xcresult",
      "include": ["apps/ios/"],
      "toolchain": ["xcodebuild", "-version"]
    }
  ]
}
```

The script must run the coverage-enabled test build and propagate failures. For example:

```bash
#!/bin/bash
set -euo pipefail
xcodebuild test \
  -project apps/ios/Example.xcodeproj \
  -scheme Example \
  -destination 'platform=iOS Simulator,id=YOUR_SIMULATOR_UDID' \
  -enableCodeCoverage YES \
  -resultBundlePath coverage/ios.xcresult
```

Use a read-only `toolchain` command that prints the actual tool version. The recorder captures its output before and after the additional suite and rejects a change or command failure. The command has a 30-second deadline and 64 KiB output limit; these limits do not shorten the test suite.

## Run and compare

1. Configure suites, tracked test/build scripts, and generated-output ignores; commit the changes. Adding suites changes the measurement policy, so take a new baseline. Do not compare the old relay-only grade as if it used this policy.
2. Keep the checkout clean. Generated reports and build products must be ignored by Git. This first multi-suite version requires a committed, unchanged HEAD throughout execution. Single-suite recording continues to support ordinary dirty-worktree reviews.
3. For `.xcresult`, choose an absent result path before starting the recorder. Archive a previous bundle outside the source tree or remove only the known generated bundle. The recorder neither deletes old artifacts nor accepts an existing bundle as a fresh run.
4. Run the project checker from that checkout:

   ```bash
   node /path/to/crap-mcp/dist/project-check.js "relay and native coverage"
   ```

   The recorder CLI also runs the entire configured plan while keeping the original primary command contract:

   ```bash
   node /path/to/crap-mcp/dist/record.js apps/relay/coverage/lcov.info -- npm --prefix apps/relay run test:coverage
   ```

5. Review the saved baseline with `review_changes` and `format:"markdown"`. The card shows each coverage suite independently. An iOS pass cannot substitute for a relay failure; all suites are required. The project checker still runs its lint, QA, benchmark and source-analysis gates.

A source directory belongs to one additional suite, or to the primary suite if it matches no additional prefix. Prefixes are literal repository-relative directories ending in `/`; they must not overlap. Reports must use different paths and suites must have unique names. Coverage counters from another suite never fill a file's missing coverage. `include` assigns coverage ownership **without excluding files from the repository scan**. Functions without measured lines remain unscored. Unsupported Swift syntax or parser timeouts remain unassessed even when XCTest passes.

## Provenance and failures

Multi-suite receipts bind to the exact Git commit and all Git-visible inputs, including Xcode project and scheme files. A new commit invalidates current coverage even if source bytes happen to match. Stored function evidence identifies its coverage suite; the combined label lists all configured suites. An immutable copy of each accepted combined receipt lives under the checkout's Git metadata in `crap-mcp-local-v2/coverage-runs/`.

Every attempt retains checkpoints under `coverage-attempts/`. Failed or interrupted runs leave current combined evidence unavailable; prior receipt files remain intact for historical inspection. Project-check history retains each suite's status. Concurrent multi-suite recorders in the same checkout are refused. If a process is killed, inspect `coverage-lock/owner.json`, verify that process has ended, and remove only that stale lock directory before retrying. Never remove a live recorder's lock.

This is local execution evidence, not a signed or hermetic build attestation. Ignored dependencies, external services and undeclared environment changes are outside the source fingerprint. Keep build settings and scripts tracked and specify the simulator/SDK/configuration used by the command. Do not configure a command that merely copies or touches an old report. There is no ingestion endpoint for arbitrary completed results, nor reuse of one suite's old receipt in a new combined run.

Source CRAP and operational scores remain separate. XCTest or relay coverage does not establish latency, scalability or reliability scores.

## Reproduce the native proof

On a Mac with Xcode command-line tools, run `npm run prove:native` from this repository. It creates a disposable, committed fixture and runs real Node test coverage plus a SwiftPM XCTest suite with the explicit `native` build system and LLVM line coverage through the same multi-suite recorder. It verifies both functions are covered, their suite identities stay separate, and the recorded Swift version matches. The fixture and logs are retained in the printed temporary directory for inspection. This proves native Swift/XCTest plus LCOV integration; it is not an iOS simulator test or a claim about any application's `.xcresult` contents.
