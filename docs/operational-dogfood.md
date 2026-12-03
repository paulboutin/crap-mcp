# Measure this MCP with a real local workload

This is a collector for **CRAP MCP itself**, not a general application load tester.
It runs a freshly built target checkout against disposable, generated TypeScript
repositories. It never connects to the installed service or a network endpoint.
Only a child process created by this collector can be killed by its restart probe.

## Run a before/after experiment

Use Node 24.12+ and install dependencies with `npm ci` in each target checkout.
Use the same Node executable and host for both sides. In the reporting checkout:

```sh
npm ci
npm run build
npm run operational:dogfood -- init
```

`init` preserves unrelated settings and refuses to replace another operational
workload. If a team manifest exists, review and commit its new operational policy.
The default targets are provisional engineering budgets chosen before collection,
not empirical production standards. This collector requires its exact versioned
policy so a run cannot quietly change the experiment's thresholds.

Prepare two isolated CRAP MCP checkouts at the commits to compare. Each target
must be clean and have its dependencies installed. Collection removes its ignored
`dist/` output and compiles it again; do not use a checkout serving live traffic.
Tracked build output is refused. From the reporting checkout, run:

```sh
npm run operational:dogfood -- collect /absolute/path/to/before-checkout
npm run operational:dogfood -- collect /absolute/path/to/after-checkout
npm run operational:dogfood -- compare BEFORE_SNAPSHOT_ID AFTER_SNAPSHOT_ID
```

Each collection imports through the built stdio MCP and prints an in-chat Markdown
card, snapshot ID, and offline dashboard report. It retains `raw.json`,
`evidence.json` and `report.md` in the reporting checkout's Git-local
`operational-collections/` directory. The raw file's SHA-256 is the evidence's
`artifactHash`. Failures are retained, too. A failed request, incomplete window or
failed integrity probe exits nonzero; inspect the artifact instead of discarding
it. If reporting is unavailable, the raw/evidence files remain for later import.

Use `get_operational_baselines` and `set_operational_baseline` to retain a selected
starting observation. Failed or partial observations can be selected without
improving their scores. Use `review_operational_changes` with both IDs and
`format:"markdown"` to render the comparison in a coding chat. No score query runs
the collector. Repeat each side at least three times before making a speed claim;
retain every run and compare raw metrics, not just a possibly saturated score.

The comparison's Markdown chat card and data response include raw before/after
metrics and qualification changes. For example, 20 ms becoming 80 ms remains
visible even if both meet a 100 ms target and both normalized scores are 100.
Raw deltas are suppressed for incompatible, stale or otherwise unmeasured
evidence. A failed integrity gate is shown separately from measured latency.
The dashboard continues to show the selected observation; use the comparison
card for the two-observation tables.

## Prove that regressions are detected

After building, run the opt-in release verification:

```sh
npm run prove:operational
```

It creates a disposable Git checkout from this repository and commits four
synthetic variants: healthy source, a 12 ms blocking page delay, a 30 ms blocking
page delay, and an intentionally reintroduced snapshot-overwrite bug. Each
variant is freshly compiled and measured through the same collector. Mutations
stay in that disposable copy; neither this checkout nor the installed service
receives injected faults. Every variant records its actual source/build identity.

The proof asserts a visible raw slowdown, a lower performance score or explicitly
incomplete unscored evidence for the larger delay, and blocked qualification for failed retention with independently measured
latency. A deterministic unit regression also checks that a slowdown and an
integrity failure stay visible when both normalized scores are exactly 100.
The real experiment does not assume that host noise permits any particular score.
It accounts for all 120 offered requests per variant, including overload timeouts.
The healthy, mild-delay and retention variants must complete all requests. If the
expected observations cannot be established, it fails and retains the evidence;
it does not relax thresholds.

The printed disposable checkout contains Git-local `negative-controls.json`,
raw artifacts, individual chat cards and comparison cards. Retain these when
reviewing a release. This verification is separate from the [optional operational CI gate](operational-ci.md);
it does not establish production capacity or a repeatable
latency improvement for ordinary code changes.

The proof also exercises that gate with a predeclared 5 ms p95 regression tolerance.
Its healthy baseline must pass, and the delay, overload and retention controls must
fail their configured checks. Gate artifacts accompany each observation. Host noise
can invalidate a proof: preserve the failed run and repeat deliberately without
loosening thresholds. This is not an automatic retry-until-green workflow.

## What the protocol measures

`mcp-pinned-pages-v1` generates 100 files containing 1,000 simple functions. A
warm-up obtains and validates one complete report snapshot. The measured load is
120 pinned-page requests, offered every 25 ms with at most four in flight. It
includes a one-second drain budget after the three-second arrival phase.

Arrivals are scheduled independently of prior completions. Latency begins at the
scheduled arrival, including client queue time. Failed and timed-out attempts
remain in the population. Undispatched requests at the deadline are incomplete,
not silently dropped. Histograms round individual observations up to the next
millisecond; p95 and p99 are never averaged. Deadline truncation makes the harness
incomplete and prevents a numerical score.

The collector samples child RSS every 100 ms where `ps` supports it. Missing RSS
is null, not zero. These samples are diagnostics, not a memory SLO or a true
allocation peak. Derive observed completion throughput from completed requests
and the load span (the greater of 3,000 ms and the last scheduled arrival plus
its observed latency); this is one offered load, not a maximum-capacity estimate.

After the load, it kills only its own server, starts a replacement and requests
the saved snapshot. Recovery measures time from termination through the valid
replacement response. The probe also compares the persisted snapshot bytes and
fixture source bytes. The entire successful collection uses a fixed ten-second
window, including recovery and idle time. Build, warm-up, import and cleanup are
outside that window. Startup failures retain their actual failed interval.

| Result | Scope |
| --- | --- |
| Performance | p95 target 25 ms; p99 target 50 ms; equal weights; failure thresholds 250/500 ms |
| Reliability | One process-restart/retrieval trial; target 1,000 ms, failure threshold 3,000 ms |
| Scalability | Unrated: no saturation sweep or sustained-capacity evidence |
| Accepted-data gate | Snapshot and generated source retention in this read-only fixture |
| Privacy/reset and external-effects gates | Unmeasured; this workload cannot qualify those guarantees |

A recovery score of 100 is **not** a 100% reliability claim. Missing gate evidence
keeps qualification unmeasured; an integrity failure blocks qualification even
when individual measured scores are high. Counts of lost data or duplicate effects
are observed confirmations, not proofs that untested effects cannot occur.

## Provenance and reproducibility

The collector checks the target Git commit/tree before and after, hashes compiled
JavaScript, grammar assets and the dependency lockfile, and records the actual
Node version, OS/architecture, CPU-model identity, CPU count and host memory.
The local `appBuild` is the compiled artifact hash; `imageHash` stays null because
there is no container image. Installed dependencies must come from the target's
lockfile (`npm ci`); this is local build provenance, not remote-build attestation.
Changes during collection invalidate the result. No source content, user records,
logs, credentials or request payloads enter the aggregate artifact.

The harness's own module hashes, fixed protocol and generated dataset hashes are
also recorded. Changing the harness, protocol, policy, resources or offered demand
makes comparisons incompatible. Measure with the same collector build on both
sides. Worktree observations remain provisional; integration needs fresh evidence
from the exact integrated source/build.

Regression tests cover queued latency, all-attempt accounting, bounded timeouts,
wrong-policy refusal, build identity, actual stdio collection/import, failed
startup retention, immutable snapshots and pinned-page behavior. Run
`npm run check` for source CRAP, anti-slop linting, tests and MCP self-review.
