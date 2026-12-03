# Optional operational CI gate

The gate returns a process exit code for explicitly configured measurements.
It does not change scores or turn a scoped pass into full operational qualification.
The bundled collection workflow measures CRAP MCP itself in disposable fixtures;
it is not a general application or production load test.

## Enable it deliberately

GitHub's **Optional operational gate** workflow can be run manually from Actions.
To run it automatically on pushes and pull requests, set the repository Actions
variable `CRAP_OPERATIONAL_CI` to `true`. It is skipped by default. Making its job
a required branch-protection check is a separate repository administration choice.
No workflow uses production credentials or the installed machine service.

Review and commit `.crap-operational-ci.json` before enabling automation. The
bundled example requires performance and reliability scores of 100 against the
existing local workload policy: p95 25 ms, p99 50 ms and restart recovery 1,000 ms.
These remain **provisional engineering budgets**, not calibrated production SLOs.
Measure repeatedly on the intended runner before treating them as release gates.
Do not relax budgets automatically after a failure.

Both required metrics and mandatory policy targets must pass. Lowering the gate's
minimum score cannot bypass a mandatory target. Missing or stale evidence, incomplete
attempts, failed harnesses and failed integrity gates fail the gate. Any missing
configuration or execution error also exits nonzero and retains an error artifact.

Every unmeasured integrity gate fails unless its name and a rationale appear in
`allowUnmeasuredGates`. The example explicitly allows unmeasured external effects
and privacy/reset because this read-only report fixture does not exercise them.
A **failed** gate cannot be exempted. Fault trials must pass; selected reliability
checks require at least one measured trial. Scalability remains unrated and outside
this example's scope. A successful result says **Configured CI checks passed**;
the report still shows the unchanged qualification and all missing evidence.

## Run locally

From a clean, committed source checkout, using Node 24.12+:

```sh
npm ci
npm run build
npm run operational:ci -- collect
```

Collection rebuilds this checkout, measures its exact source and build, imports
the observation through its stdio MCP, and evaluates the committed gate config.
This command creates disposable fixture servers and kills only its own child
server for the restart probe. It does not connect to the shared machine service.

To evaluate an already imported observation:

```sh
npm run operational:ci -- check AFTER_SNAPSHOT_ID
```

The checker requires a clean checkout and matching HEAD, source-content hash and
compiled artifact hash. Rebuilding, changing source, editing config or checking an
old commit cannot silently transfer an earlier pass. Reports are re-evaluated for
freshness and the current policy. Import remains a declaration by its collector,
not cryptographic attestation of arbitrary third-party artifacts.

Each invocation writes a new `.crap-local/operational-ci/<run-id>/` directory with
`gate.json`, `report.md` and `evidence.json`. A collecting invocation also retains
the original `collection/raw.json` and `collection/evidence.json`; startup and
partial failures are retained. Errors produce `error.json`. CI uploads these
files even when the gate fails. Exit 0 means the configured checks passed; exit 1
means rejection or execution failure. Invalid CLI syntax also exits nonzero.

## Optional raw regression checks

Budget-only CI does not detect every slowdown below a target. To enforce a raw
comparison locally, add an explicit rule before collecting:

```json
"regressions": [
  { "metric": "page-p95", "absolute": 5, "percent": 20 }
]
```

Then provide two immutable imported snapshots from the same compatible workload:

```sh
npm run operational:ci -- check AFTER_SNAPSHOT_ID BEFORE_SNAPSHOT_ID
```

Allowed worsening is the greater of the absolute tolerance (in the metric's
declared unit) and the percentage of the absolute baseline value. The example
permits 5 ms or 20%, whichever is larger. Direction comes from the metric policy,
so lower-is-better latency and higher-is-better capacity are handled correctly.
With a zero baseline, the absolute tolerance still applies. No percentiles are
averaged. A 20→80 ms change can fail even if both normalized scores are 100.

An explicit baseline is required whenever regression rules are present. Missing,
stale, incompatible or unmeasured baseline metrics fail; the tool never selects the latest
observation implicitly or approves a mismatched machine, policy or harness.
The bundled GitHub collection job performs absolute-budget checks; it does not
download or trust baselines from another run. Leave its `regressions` empty unless
you supply an explicit, compatible baseline through a custom pipeline. Keep all
runs when interpreting noise, and repeat observations before making causal claims.
