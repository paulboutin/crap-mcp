# Scalability, Performance and Reliability

These three scores describe a **named workload on a specific source, build, configuration and environment**. Each is **0–100, higher is better**. They have separate dashboard sections and chat-card rows. They are not averaged together or combined with function CRAP, the 10-point session grade, Security or Accessibility.

## What each score means

| Score | Suitable measurements | Evidence limits |
| :--- | :--- | :--- |
| Scalability | Sustainable capacity, headroom, burst recovery or cost efficiency under required service targets. | A configured concurrency limit or one successful request does not establish capacity. |
| Performance | Workload latency percentiles, startup/retrieval timings or other configured efficiency metrics. | Results apply to the measured demand, population, dataset and resources. |
| Reliability | Failure-rate bounds, recovery time and workload-specific fault outcomes. | A short successful run does not establish long-term availability. Integrity checks can block qualification independently. |

Projects choose their metrics, weights, targets, failure thresholds, minimum samples and freshness window **before measuring**. Each nonempty axis needs weights summing to one and at least one mandatory metric. The bundled policy is a provisional engineering experiment, not an industry standard.

## How a number becomes a score

For an eligible observation, normalize each metric to a value between zero and one:

```text
quality = clamp((observed − failureThreshold) / (target − failureThreshold), 0, 1)
axis score = 100 × sum(metric weight × quality)
```

The same formula handles lower-is-better latency and higher-is-better capacity: the target and failure threshold must have the appropriate ordering. Reaching or exceeding the target in the desired direction gives quality 1. Reaching the failure threshold or worse gives quality 0.

For example, a hypothetical latency policy with a target of 25 ms and failure threshold of 250 ms gives:

| Observed latency | Metric score |
| ---: | ---: |
| 5 ms | 100/100 |
| 19 ms | 100/100 |
| 100 ms | 66.7/100 |
| 250 ms | 0/100 |

If that 100 ms observation has weight 0.5 and the other metric meets its target with weight 0.5, the axis score is 83.3/100. Always inspect raw before/after values: the change from 5 to 19 ms is hidden by a saturated score of 100. A single difference is an observation; repeat comparable runs before claiming a speed gain or attributing a regression.

Percentiles come from eligible histograms; do not average p95/p99 values from separate runs. Bad-event metrics use a conservative one-sided Hoeffding upper bound with the configured confidence and independent-trial requirement. Zero observed failures therefore does not mean a zero estimated risk.

## Measured, unrated and qualification

The dashboard shows the score first, then measured/total metrics, weighted evidence, qualification and each raw observation with its target and sample count. Shared source, build, workload, attempt counts and snapshot details appear under **Workload and measurement evidence**.

| Display | Meaning |
| :--- | :--- |
| Numeric score | Every configured metric for that axis has eligible evidence. A valid score can be zero. |
| Unrated | The axis has no configured metrics or at least one metric lacks eligible evidence. |
| Bounds | Best/worst possible normalized scores given the missing weight; not a confidence interval or a substituted score. |
| Qualification: target-qualified | Required targets and evidence gates pass for this declared workload. |
| Qualification: incomplete evidence | Required metric, integrity or fault evidence is missing. A measured numeric score may still exist. |
| Qualification: measured-below-target | A mandatory metric missed its target. |
| Qualification: blocked | An integrity gate or fault check failed, regardless of a high numeric score. |

Missing metrics are never assigned zero. If measured metrics contribute 60 points and 30% of the weight is missing, show **Unrated, bounds 60–90**, not 60/100. Stale, insufficient-sample, incompatible or rejected observations retain their reasons. An old raw value can remain visible without becoming eligible for a current score.

Qualification checks include service targets, accepted-data integrity, external effects and privacy/reset, plus declared fault cases. The dashboard's “incomplete evidence” label corresponds to the API qualification state `unmeasured`; it does not change the evidence or CI decision.

## What CRAP MCP measures on itself

The [local collector](../operational-dogfood.md) exercises 120 scheduled-arrival report requests and one isolated restart. The current policy measures p95/p99 page latency and restart recovery. It checks retained snapshot bytes, but does not exercise privacy/reset, external effects or maximum sustainable capacity.

Consequently, Performance and Reliability can have measured scores while qualification remains incomplete. Scalability stays Unrated. Passing this experiment does not establish whole-application correctness, production availability or a capacity guarantee.

## Baselines, teams and CI

A fresh evidence import populates the registered checkout's live dashboard. Selecting an operational baseline is a separate explicit action; it appends a selection and preserves prior snapshots. After integration, measure the exact integrated source/build again. An older measurement cannot be relabeled as proof of the new build.

The team manifest shares policy and findings, not local operational measurements. Another checkout or machine needs its own imported evidence. GitHub artifacts do not automatically populate a workstation's dashboard.

The [optional CI gate](../operational-ci.md) can require scores, absolute targets and explicit raw-regression tolerances. A scoped gate may document unmeasured checks that it permits; that pass does not change qualification into a complete result. Preserve failed attempts and keep budgets fixed while testing.

For setup, import contracts and chat reporting, follow the [operational review workflow](../operational-health.md).
