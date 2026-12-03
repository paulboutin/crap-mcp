import { setTimeout as sleep } from "node:timers/promises";

export interface LoadPlan {
  attempts: number;
  spacingMs: number;
  concurrency: number;
  timeoutMs: number;
}

export interface LoadAttempt {
  index: number;
  scheduledMs: number;
  startedMs: number | null;
  latencyMs: number;
  outcome: "completed" | "error" | "incomplete";
}

export async function until(deadline: number) {
  await sleep(Math.max(0, Math.ceil(deadline - performance.now())));
}

async function attempt(
  plan: LoadPlan,
  index: number,
  start: number,
  request: (index: number, signal: AbortSignal) => Promise<void>,
): Promise<LoadAttempt> {
  const scheduledMs = index * plan.spacingMs;
  const deadline = start + plan.attempts * plan.spacingMs + plan.timeoutMs;
  await until(start + scheduledMs);
  const remaining = deadline - performance.now();

  const result: LoadAttempt = {
    index,
    scheduledMs,
    startedMs: null,
    latencyMs: deadline - start - scheduledMs,
    outcome: "incomplete",
  };

  if (remaining <= 0) return result;
  result.startedMs = performance.now() - start;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Error("Workload deadline exceeded"));
      }, remaining);
    });

    await Promise.race([request(index, controller.signal), timeout]);
    result.outcome = performance.now() <= deadline ? "completed" : "incomplete";
  } catch {
    result.outcome = controller.signal.aborted ? "incomplete" : "error";
  } finally {
    clearTimeout(timer);
  }

  result.latencyMs = performance.now() - start - scheduledMs;

  return result;
}

// Arrivals are fixed in advance, independent of completions. Queue time counts.
export async function pacedLoad(
  plan: LoadPlan,
  request: (index: number, signal: AbortSignal) => Promise<void>,
) {
  const start = performance.now();
  const rows: LoadAttempt[] = [];
  let next = 0;

  const worker = async () => {
    while (next < plan.attempts) {
      const index = next++;
      rows.push(await attempt(plan, index, start, request));
    }
  };

  await Promise.all(Array.from({ length: plan.concurrency }, worker));

  return rows.sort((a, b) => a.index - b.index);
}

export function latencyHistogram(rows: LoadAttempt[]) {
  const bins = new Map<number, number>();

  for (const row of rows) {
    const upper = Math.ceil(row.latencyMs);
    bins.set(upper, (bins.get(upper) ?? 0) + 1);
  }

  return {
    kind: "histogram" as const,
    samples: rows.length,
    bins: [...bins]
      .sort(([a], [b]) => a - b)
      .map(([upper, count]) => ({ upper, count })),
  };
}
