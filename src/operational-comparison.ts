import type { OperationalReport } from "./operational-store.ts";

type Axis = OperationalReport["axes"][number];

type Metric = Axis["metrics"][number];

function measuredChange(
  before: Metric | undefined,
  after: Metric,
  comparable: boolean,
) {
  if (!comparable || before?.quality == null || after.quality === null)
    return null;

  return after.raw! - before.raw!;
}

export function metricChanges(
  before: OperationalReport,
  after: OperationalReport,
  comparable: boolean,
) {
  return after.axes.flatMap((axis) => {
    const previous = before.axes.find((item) => item.axis === axis.axis);

    return axis.metrics.map((metric) => {
      const prior = previous?.metrics.find((item) => item.id === metric.id);

      return {
        axis: axis.axis,
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        before: prior?.raw ?? null,
        after: metric.raw,
        change: measuredChange(prior, metric, comparable),
        beforeReasons: prior?.reasons ?? ["Missing metric"],
        afterReasons: metric.reasons,
      };
    });
  });
}

export function qualificationChanges(
  before: OperationalReport,
  after: OperationalReport,
) {
  return after.axes.map((axis) => ({
    axis: axis.axis,
    before:
      before.axes.find((item) => item.axis === axis.axis)?.qualification ??
      null,
    after: axis.qualification,
  }));
}
